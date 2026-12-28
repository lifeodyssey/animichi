# SUT: the permitted surface of the upstream's API document (#1792), as the
# committed capture `apps/anitabi-egress/anitabi-api-surface.json` records it.
# The capture is the ONLY place a route, an upstream path, or a query parameter
# can come from: the service builds its requests from it, and the caller's two
# operations mirror it. Freezing the capture here is what makes widening the
# service a reviewed edit to two files rather than a quiet one to a constant.
require "minitest/autorun"
require "json"
require "open3"

class AnitabiEgressSurfaceTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  CAPTURE = "apps/anitabi-egress/anitabi-api-surface.json"
  SERVICE_BUILDER = "apps/anitabi-egress/src/upstream-operations.ts"
  CATALOG_CALLER = "workers/catalog/src/ingest/anitabi-egress.ts"

  # The two operations the document describes, and the two routes this service
  # serves. A capture edited to add a third fails here and in the service's own
  # unit tests — the two places a widening must be reviewed.
  OPERATIONS = [
    {
      "name" => "points",
      "egressPathTemplate" => "/anitabi/points/{bangumiId}",
      "upstreamPathTemplate" => "/bangumi/{bangumiId}/points/detail",
      "query" => [{ "name" => "haveImage", "value" => "true" }],
    },
    {
      "name" => "lite",
      "egressPathTemplate" => "/anitabi/lite/{bangumiId}",
      "upstreamPathTemplate" => "/bangumi/{bangumiId}/lite",
      "query" => [],
    },
  ].freeze

  # The image sizes the document permits, and the case that asks for none.
  IMAGE_PLANS = {
    "queryParameter" => "plan",
    "values" => %w[h160 h360],
    "fullResolution" => "omit the plan parameter",
  }.freeze

  # The main domain the document forbids requesting. It is neither of the two
  # origins the capture permits, and no module that builds a request may use it.
  #
  # The pattern is case-insensitive (`i`) because URL schemes and hostnames are
  # case-insensitive by specification — an all-uppercase `HTTPS://ANITABI.CN`
  # must not walk past the guard. The optional trailing dot (`\.?`) accepts
  # the fully-qualified form `anitabi.cn.` which resolves identically; without
  # it the negative lookahead would reject the dot as a hostname-continuation
  # character and the guard would be evaded.
  #
  # The lookahead is what keeps the two PERMITTED origins — `api.anitabi.cn` and
  # `image.anitabi.cn` — from matching: it excludes only what would continue the
  # hostname (a label character or a dot). A path does not, so `anitabi.cn/…` is
  # the main domain with a path on it, refused like the bare origin.
  FORBIDDEN_MAIN_ORIGIN = "https://anitabi.cn"
  FORBIDDEN_URL = %r{https?://(?:www\.)?anitabi\.cn\.?(?![\w.-])}i

  # The shapes a request to that domain can take: the rule's own subject, over a
  # line rather than over the tree, because the tree asks for the main domain in
  # NEITHER version of the pattern and only a probe can tell the two apart
  # (#1809). A path on the domain is the same destination as the bare origin —
  # the shape `apiOrigin` being pinned happens to prevent at the one fetch site,
  # which is why this guard read stricter than it was.
  FORBIDDEN_URL_SHAPES = [
    "https://anitabi.cn",
    "https://anitabi.cn/",
    "https://anitabi.cn/anything",
    "https://anitabi.cn/bangumi/2461/points/detail?haveImage=true",
    "http://anitabi.cn/x",
    "https://anitabi.cn:8443/x",
    "https://www.anitabi.cn/x",
    %(const url = "https://anitabi.cn" + "/bangumi/1/lite";),
    # Case evasion: URL schemes and hostnames are case-insensitive (#1809)
    "HTTPS://ANITABI.CN/",
    # Terminal dot: fully-qualified form resolves identically (#1809)
    "https://anitabi.cn.",
    "http://ANITABI.CN./bangumi/1/lite",
  ].freeze

  # The modules that build a request URL: the service's own source, and the
  # catalog's ingest and media paths. Scanned rather than the whole tree,
  # because the domain also appears as RECORDED ATTRIBUTION — the licence a
  # catalogued work carries — which is data, not a destination.
  REQUEST_BUILDERS = ["apps/anitabi-egress/src", "workers/catalog/src/ingest", "workers/catalog/src/media"].freeze
  ATTRIBUTION = /license\s*:/

  def test_the_capture_separates_data_routes_from_the_thumbnail_route
    assert_equal OPERATIONS, capture["operations"],
                 "#{CAPTURE} must declare exactly two data operations"
    assert_equal({ "name" => "thumb", "egressPathTemplate" => "/anitabi/thumb/{plan}/{asset}" },
                 capture.fetch("imageOperation"))
  end

  def test_the_capture_records_the_image_plans_the_document_permits
    assert_equal IMAGE_PLANS, capture["imagePlans"],
                 "#{CAPTURE}: the document permits ?plan=h160, ?plan=h360, and no parameter at all"
  end

  def test_the_capture_records_the_forbidden_main_domain
    assert_equal FORBIDDEN_MAIN_ORIGIN, capture["forbiddenMainOrigin"]
    refute_includes [capture["apiOrigin"], capture["imageOrigin"]], capture["forbiddenMainOrigin"],
                    "#{CAPTURE}: the forbidden main domain is not one of the permitted origins"
    assert_equal "https://api.anitabi.cn", capture["apiOrigin"]
    assert_equal "https://image.anitabi.cn", capture["imageOrigin"]
  end

  def test_the_service_builds_its_requests_from_the_capture
    source = read(SERVICE_BUILDER)
    assert_includes source, "surface.operations",
                    "#{SERVICE_BUILDER} must build its routes from the capture, not from literals"
    assert_includes source, "surface.imageOperation"
    assert_includes source, "surface.imagePlans"
    refute_includes source, capture.fetch("imageOrigin")
    refute_match %r{"/anitabi/(?:points|lite|thumb)/}, source,
                 "#{SERVICE_BUILDER} hardcodes a route the capture is supposed to own"
    refute_includes source, capture["apiOrigin"],
                    "#{SERVICE_BUILDER} hardcodes the upstream origin; it belongs to the capture"
  end

  def test_the_caller_serves_the_capture_s_routes
    caller = read(CATALOG_CALLER)
    capture["operations"].each do |operation|
      path = operation["egressPathTemplate"].sub("/{bangumiId}", "/")
      assert_includes caller, path,
                      "#{CATALOG_CALLER} must call #{operation['egressPathTemplate']}, the route the service serves"
    end
  end

  def test_no_request_builder_requests_the_forbidden_main_domain
    offenders = request_builders.flat_map do |path|
      read(path).each_line.with_index(1)
                 .reject { |line, _| line.match?(ATTRIBUTION) }
                 .select { |line, _| line.match?(FORBIDDEN_URL) }
                 .map { |line, number| "#{path}:#{number}: #{line.strip}" }
    end
    assert_empty(offenders,
                 "the upstream forbids requesting its main domain in any scenario; these lines ask for it:\n  " \
                 "#{offenders.join("\n  ")}")
  end

  # Every shape in that table is one destination, and the one rule refuses all
  # of them.
  def test_the_forbidden_url_check_refuses_the_main_domain_in_every_shape
    FORBIDDEN_URL_SHAPES.each do |line|
      assert_match FORBIDDEN_URL, line, "#{line} requests the main domain the API document forbids"
    end
  end

  # The other half of the rule: the two origins the capture DOES permit are
  # subdomains of the forbidden one, and a rule that refused them would refuse
  # the service. A hostname that merely continues the name is a different host.
  def test_the_forbidden_url_check_does_not_refuse_what_the_capture_permits
    [
      "https://api.anitabi.cn/bangumi/2461/points/detail?haveImage=true",
      "https://api.anitabi.cn/bangumi/2461/lite",
      "https://image.anitabi.cn/bangumi/1/p.jpg",
      "https://anitabi.cn.example.test/x",
      # Hostname that merely contains the forbidden domain as a substring
      "https://evil-anitabi.cn/x",
      "https://anitabi.cn.evil.com/x",
    ].each do |line|
      refute_match FORBIDDEN_URL, line, "#{line} is not a request to the main domain"
    end
  end

  private

  def request_builders
    REQUEST_BUILDERS.flat_map do |directory|
      Dir.glob(File.join(ROOT, directory, "**", "*.ts")).map { |path| path.delete_prefix("#{ROOT}/") }
    end.sort
  end

  def capture
    JSON.parse(File.read(File.join(ROOT, CAPTURE)))
  end

  def read(path)
    File.read(File.join(ROOT, path))
  end

  def text_of(path)
    text = File.binread(File.join(ROOT, path))
    return "" if text.include?("\0")

    text.force_encoding(Encoding::UTF_8).scrub
  end

  def repository_files
    out, err, status = Open3.capture3("git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", chdir: ROOT)
    assert_predicate(status, :success?, "git ls-files failed: #{err}")
    out.split("\0").select { |path| File.file?(File.join(ROOT, path)) }
  end
end

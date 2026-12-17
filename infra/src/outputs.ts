import { catalogMediaBucket, catalogSnapshotBucket, mapTilesBucket } from "./buckets.ts"

export const catalogBucketName = catalogMediaBucket.name;
export const tilesBucketName = mapTilesBucket.name;
export const snapshotBucketName = catalogSnapshotBucket.name;

// ESC imports the CI pair by name. The service principal has separate credentials.
export {
  stagingAccessClientId,
  stagingAccessClientSecret,
  stagingServicePrincipalClientId,
  stagingServicePrincipalClientSecret,
} from "./staging-access.ts"

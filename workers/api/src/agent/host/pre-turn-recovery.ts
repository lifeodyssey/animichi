/** Coordinates pre-turn recovery scans and reconciliation without redundant round-trips. */
export interface PreTurnRecoveryPorts<TSelection, TAdmission, TUnsettled> {
  scanSelections(): PromiseLike<readonly TSelection[]>;
  scanAdmissions(): PromiseLike<readonly TAdmission[]>;
  scanUnsettled(): PromiseLike<readonly TUnsettled[]>;
  reconcileSelection(item: TSelection): Promise<unknown>;
  reconcileAdmission(item: TAdmission): Promise<unknown>;
  settleOperation(item: TUnsettled): Promise<unknown>;
}

/** Reconcile pending selections, skipping a second scan when none were pending. */
export async function reconcilePendingSelections<TSelection>(
  pending: readonly TSelection[],
  scanSelections: () => PromiseLike<readonly TSelection[]>,
  reconcileSelection: (item: TSelection) => Promise<unknown>,
): Promise<boolean> {
  if (pending.length === 0) return false;
  for (const item of pending) await reconcileSelection(item);
  return (await scanSelections()).length > 0;
}

/** Reconcile pending model admissions and settle unsettled obligations. */
async function reconcilePendingAdmissions<TAdmission, TUnsettled>(
  admissions: readonly TAdmission[],
  unsettled: readonly TUnsettled[],
  ports: Pick<PreTurnRecoveryPorts<unknown, TAdmission, TUnsettled>, "scanUnsettled" | "reconcileAdmission" | "settleOperation">,
): Promise<void> {
  for (const item of admissions) await ports.reconcileAdmission(item);
  const obligations = admissions.length === 0 ? unsettled : await ports.scanUnsettled();
  for (const item of obligations) await ports.settleOperation(item);
}

function scanRecoveryState<TSelection, TAdmission, TUnsettled>(
  ports: PreTurnRecoveryPorts<TSelection, TAdmission, TUnsettled>,
): Promise<[readonly TSelection[], readonly TAdmission[], readonly TUnsettled[]]> {
  return Promise.all([ports.scanSelections(), ports.scanAdmissions(), ports.scanUnsettled()]);
}

/** Pre-turn recovery for a model turn: scans in parallel, blocks if selections remain pending. */
export async function recoverBeforeModelTurn<TSelection, TAdmission, TUnsettled>(
  ports: PreTurnRecoveryPorts<TSelection, TAdmission, TUnsettled>,
): Promise<{ blocked: boolean }> {
  const [selections, admissions, unsettled] = await scanRecoveryState(ports);
  const blocked = await reconcilePendingSelections(selections, () => ports.scanSelections(), (item) => ports.reconcileSelection(item));
  if (blocked) return { blocked: true };
  await reconcilePendingAdmissions(admissions, unsettled, ports);
  return { blocked: false };
}

/** Pre-turn recovery for a selection submission: scans in parallel, then reconciles admissions and selections. */
export async function recoverBeforeSelection<TSelection, TAdmission, TUnsettled>(
  ports: PreTurnRecoveryPorts<TSelection, TAdmission, TUnsettled>,
): Promise<void> {
  const [selections, admissions, unsettled] = await scanRecoveryState(ports);
  await reconcilePendingAdmissions(admissions, unsettled, ports);
  await reconcilePendingSelections(selections, () => ports.scanSelections(), (item) => ports.reconcileSelection(item));
}

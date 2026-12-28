import type {
  AccountDeletionDecision, AccountDeletionPreview, AccountDeletionTarget, LinkedAccountTransaction
} from '@beecount/api-client'

// Indexed by the position in a single immutable preview. Transaction IDs alone
// are not unique across ledgers. Missing means undecided, never delete by default.
export type AccountChoices = Record<number, AccountDeletionTarget | 'delete' | undefined>

// Show a stable identifier only for otherwise indistinguishable options.
export function destinationLabels(targets: AccountDeletionTarget[]) {
  const counts = new Map<string, number>()
  for (const { name } of targets) counts.set(name, (counts.get(name) ?? 0) + 1)
  return new Map(targets.map(({ name, id }) => [id, counts.get(name) === 1 ? name : name + ' · ' + id]))
}

export function canMoveTo(tx: LinkedAccountTransaction, target: AccountDeletionTarget) {
  return tx.can_move && tx.side !== 'both' && (tx.other_account_id
    ? tx.other_account_id !== target.id
    : tx.other_account_name !== target.name)
}

export function fillUndecided(preview: AccountDeletionPreview, choices: AccountChoices, target: AccountDeletionTarget) {
  const next = { ...choices }
  preview.transactions.forEach((tx, index) => {
    if (!next[index] && canMoveTo(tx, target)) next[index] = target
  })
  return next
}

export function reviewDecisions(preview: AccountDeletionPreview, choices: AccountChoices) {
  const decisions: AccountDeletionDecision[] = []
  let deleted = 0
  preview.transactions.forEach((tx, index) => {
    const choice = choices[index]
    if (choice === undefined) return
    const key = { ledger_id: tx.ledger_id, tx_id: tx.tx_id, expected_revision: tx.revision }
    if (choice === 'delete') {
      deleted++
      decisions.push({ ...key, action: 'delete' })
    } else if (canMoveTo(tx, choice)) {
      decisions.push({ ...key, action: 'move', target_account_id: choice.id, target_revision: choice.revision })
    }
  })
  return { decisions, deleted, moved: decisions.length - deleted, pending: preview.transactions.length - decisions.length }
}

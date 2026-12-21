export function allocatePaise(weights, available) {
  const total = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (total === 0n) return weights.map(() => 0);
  const budget = BigInt(available) < total ? BigInt(available) : total;
  const shares = weights.map((weight, index) => {
    const weighted = BigInt(weight) * budget;
    return { index, amount: weighted / total, remainder: weighted % total };
  });
  let remaining = budget - shares.reduce((sum, share) => sum + share.amount, 0n);
  const ranked = [...shares].sort((left, right) => left.remainder === right.remainder
    ? left.index - right.index : left.remainder > right.remainder ? -1 : 1);
  for (const share of ranked) {
    if (remaining === 0n) break;
    share.amount += 1n;
    remaining -= 1n;
  }
  return shares.map(({ amount }) => Number(amount));
}

export class CycleError extends Error {
  constructor(public readonly tables: string[]) {
    super(`Sandprint: circular "after" rules between tables: ${tables.join(", ")}`);
    this.name = "CycleError";
  }
}

export function orderTables(rules: Record<string, { after?: string[] }>, implied: [first: string, then: string][] = []): string[] {
  const names = Object.keys(rules);
  const known = new Set(names);
  const indegree = new Map<string, number>(names.map((n) => [n, 0]));
  const next = new Map<string, string[]>(names.map((n) => [n, []]));
  const link = (first: string, then: string) => {
    next.get(first)!.push(then);
    indegree.set(then, indegree.get(then)! + 1);
  };
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const name = stack.pop()!;
      if (name === to) return true;
      if (seen.has(name)) continue;
      seen.add(name);
      stack.push(...next.get(name)!);
    }
    return false;
  };

  for (const name of names) {
    for (const dep of rules[name]?.after ?? []) {
      if (!known.has(dep)) {
        throw new Error(`Sandprint: table "${name}" has after: "${dep}", but "${dep}" has no rule`);
      }
      link(dep, name);
    }
  }
  for (const [first, then] of implied) {
    if (first !== then && known.has(first) && known.has(then) && !reaches(then, first)) link(first, then);
  }

  const queue = names.filter((n) => indegree.get(n) === 0);
  const order: string[] = [];

  while (queue.length > 0) {
    const name = queue.shift()!;
    order.push(name);
    for (const child of next.get(name)!) {
      const left = indegree.get(child)! - 1;
      indegree.set(child, left);
      if (left === 0) queue.push(child);
    }
  }

  if (order.length !== names.length) {
    throw new CycleError(names.filter((n) => !order.includes(n)));
  }

  return order;
}

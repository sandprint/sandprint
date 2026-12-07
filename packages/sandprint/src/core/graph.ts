export class CycleError extends Error {
  constructor(public readonly tables: string[]) {
    super(`Sandprint: circular "after" rules between tables: ${tables.join(", ")}`);
    this.name = "CycleError";
  }
}

export function orderTables(rules: Record<string, { after?: string[] }>): string[] {
  const names = Object.keys(rules);
  const known = new Set(names);
  const indegree = new Map<string, number>(names.map((n) => [n, 0]));
  const next = new Map<string, string[]>(names.map((n) => [n, []]));

  for (const name of names) {
    for (const dep of rules[name]?.after ?? []) {
      if (!known.has(dep)) {
        throw new Error(`Sandprint: table "${name}" has after: "${dep}", but "${dep}" has no rule`);
      }
      next.get(dep)!.push(name);
      indegree.set(name, indegree.get(name)! + 1);
    }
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

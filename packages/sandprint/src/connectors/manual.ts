import type { Connector, Row } from "../core/types.js";

export interface ManualOptions {
  name: string;
  instructions: string;
  identify?: (user: Row) => string | null | undefined;
}

export function manual(options: ManualOptions): Connector {
  return {
    name: options.name,
    identify: options.identify ?? ((user) => String(user.id ?? "")),
    async erase() {
      return { state: "manual", note: options.instructions };
    },
  };
}

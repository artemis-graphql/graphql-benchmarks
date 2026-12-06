import { isDeepStrictEqual } from "node:util";
import type { Scenario } from "./scenarios.ts";
import { postJson } from "./servers.ts";

export interface Validated {
  body: string;
  expectedLength: number;
}

/** Sends the scenario once and compares the response with the expected data. */
export async function validate(url: string, scenario: Scenario): Promise<Validated> {
  const body = JSON.stringify({ query: scenario.query, variables: scenario.variables });
  const { status, text } = await postJson(url, body, 10_000);
  if (status !== 200) throw new Error(`HTTP ${status}: ${text.slice(0, 300)}`);
  let json: { data?: unknown; errors?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`response is not JSON: ${text.slice(0, 300)}`);
  }
  if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors).slice(0, 300)}`);
  if (!isDeepStrictEqual(json.data, scenario.expected())) {
    throw new Error(`unexpected data: ${JSON.stringify(json.data).slice(0, 300)}`);
  }
  return { body, expectedLength: text.length };
}

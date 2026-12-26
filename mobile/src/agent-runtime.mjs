export const available = true;
export { builtinSkillCatalog, loadBuiltinSkill } from "./builtin-skills.mjs";
export async function createSerialAgent(options) {
  const runtime = await import("./pi-agent.mjs");
  return runtime.createSerialAgent(options);
}

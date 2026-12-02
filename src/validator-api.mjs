import './adapters/handle-adapter.js';
import './validator.js';

const core = globalThis.FDOValidatorCore;
export function createHandleResolver() {
  return core.createResolverRegistry([core.createResolver(globalThis.FDOHandleAdapter.createAdapter())]);
}
export async function validateFDOWithRecord(pid, resolver = createHandleResolver()) {
  return core.createValidator(resolver).validateInstance(resolver.canonicalizePid(pid));
}
export async function validateFDO(pid) {
  const { report } = await validateFDOWithRecord(pid);
  return report;
}

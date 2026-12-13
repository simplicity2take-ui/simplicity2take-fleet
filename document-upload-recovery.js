/* Browser-local receipt for an unresolved document upload. No document content or descriptive fields. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FleetDocumentRecovery = api.create({
    storage: () => root.localStorage,
    locks: root.navigator?.locks,
    crypto: root.crypto
  });
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const hashPattern = /^[0-9a-f]{64}$/;
  const validRevision = value => value === null || (Number.isSafeInteger(value) && value >= 1);
  const invalid = () => new Error("O registo de recuperação do documento não pôde ser confirmado. Não inicie outro carregamento.");
  function validate(record) {
    if (!record || record.v !== 1 || !uuid.test(record.uploadId) ||
        !uuid.test(record.creationId) || !hashPattern.test(record.scopeHash) ||
        !validRevision(record.editRevision) || !validRevision(record.sqlRevision) ||
        !["drive", "sql"].includes(record.phase) ||
        (record.phase === "sql" ? !hashPattern.test(record.intentHash) :
          record.intentHash !== null)) throw invalid();
    return {v:1, uploadId:record.uploadId, creationId:record.creationId,
      scopeHash:record.scopeHash, editRevision:record.editRevision, phase:record.phase,
      intentHash:record.intentHash, sqlRevision:record.sqlRevision};
  }
  function create({storage, locks, crypto}) {
    async function hash(value) {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
      return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    async function run(actor, work) {
      if (!actor || !locks?.request || !crypto?.subtle) {
        throw new Error("Este navegador não permite garantir a recuperação segura do carregamento. Use um navegador atualizado.");
      }
      const key = "s2t-fleet-document-pending-v1:" + await hash(actor);
      return locks.request(key, {mode:"exclusive", ifAvailable:true}, async lock => {
        if (!lock) throw new Error("Já existe uma gravação de documento em curso neste navegador.");
        let store;
        try { store = storage(); } catch { throw invalid(); }
        function read() {
          try {
            const raw = store.getItem(key);
            return raw === null ? null : validate(JSON.parse(raw));
          } catch { throw invalid(); }
        }
        function write(record) {
          const clean = validate(record);
          try {
            const raw = JSON.stringify(clean);
            store.setItem(key, raw);
            if (store.getItem(key) !== raw) throw invalid();
          } catch { throw invalid(); }
          return clean;
        }
        function clear(uploadId) {
          const current = read();
          if (!current || current.uploadId !== uploadId) throw invalid();
          try {
            store.removeItem(key);
            if (store.getItem(key) !== null) throw invalid();
          } catch { throw invalid(); }
        }
        return work({hash, read, write, clear});
      });
    }
    return {run};
  }
  return {create};
});

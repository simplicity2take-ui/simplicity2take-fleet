const {webcrypto} = require('node:crypto');
const {create} = require('../../document-upload-recovery.js');

// Each VM test represents a separate browser profile. Exercise the real
// recovery module against synthetic browser storage and lock capabilities.
function documentRecoveryWindow() {
  const values = new Map(), held = new Set();
  return {FleetDocumentRecovery:create({
    storage: () => ({
      getItem: key => values.get(key) ?? null,
      setItem: (key,value) => values.set(key,value),
      removeItem: key => values.delete(key)
    }),
    locks: {async request(key,options,work) {
      if (held.has(key)) return work(null);
      held.add(key);
      try {return await work({});} finally {held.delete(key);}
    }},
    crypto:webcrypto
  })};
}
module.exports = {documentRecoveryWindow};

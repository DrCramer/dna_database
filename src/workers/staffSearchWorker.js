const { workerData } = require('node:worker_threads');
const { compareStaffProfiles } = require('../services/contamination/staffComparisonService');

const output = require('./searchResultParts').workerOutput();
compareStaffProfiles(workerData, output).then(output.finish).catch(error => {
  // A failed partition fails the whole search; no partial readiness/publication.
  setImmediate(() => { throw error; });
});

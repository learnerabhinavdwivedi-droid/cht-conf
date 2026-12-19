const attachmentsFromDir = require('../lib/attachments-from-dir');
const fs = require('../lib/sync-fs');
const pouch = require('../lib/db');
const insertOrReplace = require('../lib/insert-or-replace');
const warnUploadOverwrite = require('../lib/warn-upload-overwrite');
const { info, warn } = require('../lib/log');

function filterAttachments(attachments, settings) {
  if (!attachments || !settings) {
    return;
  }

  const settingsStr = JSON.stringify(settings);

  return Object
    .entries(attachments)
    .reduce((accumulator, [key, value]) => {
      if (settingsStr.indexOf(key) > -1) {
        accumulator[key] = value;
      }
      return accumulator;
    }, {});
}

const readConfiguration = (configPath, directoryPath, dbDocName) => {
  if (!configPath && !directoryPath && !dbDocName) {
    warn('Information missing: Make sure to provide the configuration file path and the directory path.');
    return;
  }

  const jsonPath = fs.path.resolve(configPath);
  if (!fs.exists(jsonPath)) {
    warn(`No configuration file found at path: ${jsonPath}`);
    return;
  }

  return { jsonPath, json: fs.readJson(jsonPath) };
};

const checkConfiguration = ({ validate, settings, attachments, dbDocName, jsonPath }) => {
  if (!validate) {
    return;
  }

  const { valid, error } = validate(settings, attachments);
  if (!valid) {
    throw new Error(`Invalid ${dbDocName} configuration in ${jsonPath}: ${error}`);
  }
};

const uploadDoc = async (doc) => {
  const db = pouch();

  const changes = await warnUploadOverwrite.preUploadDoc(db, doc);

  if (changes) {
    await insertOrReplace(db, doc);
    info('Configuration upload complete!');
  } else {
    info('Configuration not uploaded as no changes found');
  }

  await warnUploadOverwrite.postUploadDoc(db, doc);
};

/**
 * Upload Configuration to DB's document
 * @param configPath (Mandatory) String. Path to configuration json file.
 * @param directoryPath (Mandatory) String. Path to directory of attachments.
 * @param dbDocName (Mandatory) String. DB's document name.
 * @param options (Optional) Object with:
 *        - processJson Function. Receives the content of configuration json and
 *          returns an object that is used for extending the DB's document.
 *        - validate Function. Receives the settings and the attachments from the
 *          directory, and returns `{ valid, error }`. Nothing is uploaded when it is not valid.
 * @return {Promise<void>}
 */
async function uploadConfigurationDocs(configPath, directoryPath, dbDocName, { processJson, validate } = {}) {
  const configuration = readConfiguration(configPath, directoryPath, dbDocName);
  if (!configuration) {
    return;
  }

  const { jsonPath, json } = configuration;
  const settings = processJson ? processJson(json) : json;
  const attachments = attachmentsFromDir(directoryPath);

  checkConfiguration({ validate, settings, attachments, dbDocName, jsonPath });

  const baseDocument = {
    _id: dbDocName,
    _attachments: filterAttachments(attachments, settings)
  };
  await uploadDoc(Object.assign({}, baseDocument, settings));
}

module.exports = uploadConfigurationDocs;

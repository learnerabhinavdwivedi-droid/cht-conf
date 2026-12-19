const { pipeline } = require('node:stream/promises');
const fs = require('./sync-fs');
const google = require('googleapis').google;
const googleAuth = require('./google-auth');
const { info, warn } = require('./log');

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

// Failures of the connection rather than of the request: the same export asked again can succeed.
// node-fetch, under googleapis, reports a chunked response whose socket closed before the body
// ended as `ERR_STREAM_PREMATURE_CLOSE` (#828).
const TRANSIENT_CODES = new Set([
  'ERR_STREAM_PREMATURE_CLOSE',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
]);

const isTransient = err => Boolean(err && TRANSIENT_CODES.has(err.code));

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// One export, written to `target`. `pipeline` settles once the file is written and closed, and
// rejects on an error from either stream, so the next export never starts while this file is
// still being flushed.
const exportFile = async ({ drive, auth, mimeType }, fileId, target) => {
  const res = await drive.files.export({ auth, fileId, mimeType }, { responseType:'stream' });
  await pipeline(res.data, fs.fs.createWriteStream(target));
};

const exportWithRetry = async (context, fileId, target, attempt = 1) => {
  try {
    await exportFile(context, fileId, target);
  } catch (err) {
    if (attempt >= MAX_ATTEMPTS || !isTransient(err)) {
      throw err;
    }
    warn(`Exporting ${fileId} failed (${err.message}); retrying, attempt ${attempt + 1} of ${MAX_ATTEMPTS}…`);
    await wait(RETRY_DELAY_MS * attempt);
    await exportWithRetry(context, fileId, target, attempt + 1);
  }
};

const fetchFile = async (context, fileId, target) => {
  fs.mkdir(fs.path.dirname(target));
  info(`Exporting ${fileId} from google drive to ${target}…`);

  try {
    await exportWithRetry(context, fileId, target);
  } catch (err) {
    // A failed export leaves no partial file behind for a later step to read as a form.
    fs.fs.rmSync(target, { force: true });
    throw err;
  }
  info(`Successfully wrote ${target}.`);
};

// List of valid MIME types: https://developers.google.com/drive/api/v3/manage-downloads#downloading_google_documents
module.exports = async (filesJson, targetDir, mimeType) => {
  const auth = await googleAuth();
  const context = { drive: google.drive({ auth, version:'v3' }), auth, mimeType };

  const files = fs.readJson(filesJson);

  // One file at a time, in order.
  await Object.keys(files).reduce(
    (previous, localName) => previous.then(() => fetchFile(context, files[localName], `${targetDir}/${localName}`)),
    Promise.resolve()
  );
};

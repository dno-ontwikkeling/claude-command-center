'use strict';

// electron-builder config for a signed Windows release: package.json's "build"
// block plus Azure Artifact Signing. The release workflow passes it with
// --config only when signing is configured (see docs/RELEASING.md); a plain
// `npm run dist` never loads it and stays unsigned.

const { build } = require('../package.json');

function required(name) {
  const value = (process.env[name] || '').trim();
  if (!value) throw new Error(`Signing is enabled but ${name} is not set (see docs/RELEASING.md).`);
  return value;
}

module.exports = {
  ...build,
  // A file that could not be signed fails the build instead of shipping as is.
  forceCodeSigning: true,
  win: {
    ...build.win,
    // electron-builder signs .exe files by default; these are PE files as well.
    signExts: ['.dll', '.node'],
    // Only used by electron-updater, which the app does not have.
    verifyUpdateCodeSignature: false,
    azureSignOptions: {
      publisherName: build.productName,
      endpoint: required('AZURE_SIGNING_ENDPOINT'),
      codeSigningAccountName: required('AZURE_SIGNING_ACCOUNT'),
      certificateProfileName: required('AZURE_SIGNING_PROFILE'),
      fileDigest: 'SHA256',
      timestampRfc3161: 'http://timestamp.acs.microsoft.com',
      timestampDigest: 'SHA256',
    },
  },
};

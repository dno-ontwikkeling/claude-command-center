'use strict';

// build/signing.config.js is what a signed release build passes to
// electron-builder with --config. It replaces package.json's "build" block, so
// it must carry all of it, and add only the signing options.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const pkg = require('../package.json');

const VARS = {
  AZURE_SIGNING_ENDPOINT: 'https://example.invalid/',
  AZURE_SIGNING_ACCOUNT: 'test-account',
  AZURE_SIGNING_PROFILE: 'test-profile',
};

function load(env) {
  const saved = {};
  for (const name of Object.keys(VARS)) {
    saved[name] = process.env[name];
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
  try {
    delete require.cache[require.resolve('../build/signing.config.js')];
    return require('../build/signing.config.js');
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('takes the signing account from the environment', () => {
  const { win } = load(VARS);
  assert.deepEqual(win.azureSignOptions, {
    publisherName: pkg.build.productName,
    endpoint: VARS.AZURE_SIGNING_ENDPOINT,
    codeSigningAccountName: VARS.AZURE_SIGNING_ACCOUNT,
    certificateProfileName: VARS.AZURE_SIGNING_PROFILE,
    fileDigest: 'SHA256',
    timestampRfc3161: 'http://timestamp.acs.microsoft.com',
    timestampDigest: 'SHA256',
  });
});

test('signs DLLs and native modules too, and fails the build when signing fails', () => {
  const config = load(VARS);
  assert.deepEqual(config.win.signExts, ['.dll', '.node']);
  assert.equal(config.forceCodeSigning, true);
});

test('keeps the package.json build config, without changing it', () => {
  const before = JSON.stringify(pkg.build);
  const config = load(VARS);
  for (const [key, value] of Object.entries(pkg.build)) {
    if (key !== 'win') assert.deepEqual(config[key], value, key);
  }
  assert.deepEqual(config.win.target, pkg.build.win.target);
  assert.equal(JSON.stringify(pkg.build), before);
});

test('an unset, empty or blank variable stops the build and is named', () => {
  for (const name of Object.keys(VARS)) {
    for (const value of [undefined, '', '  ']) {
      assert.throws(() => load({ ...VARS, [name]: value }), new RegExp(name), `${name}=${value}`);
    }
  }
});

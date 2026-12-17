'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKmsPasswordAdapter } = require('./kms-password-adapter');

const identity = {
  projectId: 'agrogami-test',
  uid: 'staging-member-uid',
  loginId: 'member07',
  operationId: 'A'.repeat(43)
};
const keyName = 'projects/agrogami-test/locations/global/keyRings/staging/cryptoKeys/password-reset';
const keyVersion = keyName + '/cryptoKeyVersions/1';
const password = 'stable-staging-temporary-password';
const crc32c = {
  calculate(data) {
    return [...data].reduce((sum, byte) => (sum + byte) >>> 0, 0);
  }
};

function fixture({ corruptCiphertextCrc = false, corruptPlaintextCrc = false } = {}) {
  let encryptedRequest;
  let decryptedRequest;
  const ciphertext = Buffer.from('mock-ciphertext');
  const plaintext = Buffer.from(password, 'utf8');
  const client = {
    async encrypt(request) {
      encryptedRequest = request;
      return [{
        name: keyVersion,
        ciphertext,
        verifiedPlaintextCrc32c: true,
        verifiedAdditionalAuthenticatedDataCrc32c: true,
        ciphertextCrc32c: { value: crc32c.calculate(ciphertext) + (corruptCiphertextCrc ? 1 : 0) }
      }];
    },
    async decrypt(request) {
      decryptedRequest = request;
      return [{
        plaintext,
        verifiedCiphertextCrc32c: true,
        verifiedAdditionalAuthenticatedDataCrc32c: true,
        plaintextCrc32c: { value: crc32c.calculate(plaintext) + (corruptPlaintextCrc ? 1 : 0) }
      }];
    }
  };
  return {
    adapter: createKmsPasswordAdapter({ client, crc32c, keyName }),
    get encryptedRequest() { return encryptedRequest; },
    get decryptedRequest() { return decryptedRequest; }
  };
}

test('encrypts with staging key, operation-bound AAD and verified CRC32C', async () => {
  const f = fixture();
  const encrypted = await f.adapter.encrypt(password, identity);
  assert.equal(encrypted.ciphertext, Buffer.from('mock-ciphertext').toString('base64'));
  assert.equal(encrypted.keyVersion, keyVersion);
  assert.equal(f.encryptedRequest.name, keyName);
  assert.equal(f.encryptedRequest.additionalAuthenticatedData.toString('utf8').includes(identity.operationId), true);
  assert.equal(f.encryptedRequest.plaintext.toString('utf8'), password);
});

test('decrypts only with the exact staging key version and matching AAD', async () => {
  const f = fixture();
  const result = await f.adapter.decrypt({
    ciphertext: Buffer.from('mock-ciphertext').toString('base64'),
    keyVersion
  }, identity);
  assert.equal(result, password);
  assert.equal(f.decryptedRequest.name, keyVersion);
  assert.equal(f.decryptedRequest.additionalAuthenticatedData.toString('utf8').includes(identity.uid), true);
});

test('rejects a key outside staging before calling KMS', async () => {
  assert.throws(() => createKmsPasswordAdapter({
    client: { encrypt: async () => [], decrypt: async () => [] },
    crc32c,
    keyName: keyName.replace('agrogami-test', 'production')
  }), /configuration/);
});

test('rejects corrupted KMS ciphertext response checksum', async () => {
  const f = fixture({ corruptCiphertextCrc: true });
  await assert.rejects(f.adapter.encrypt(password, identity), /integrity/);
});

test('rejects corrupted KMS plaintext response checksum', async () => {
  const f = fixture({ corruptPlaintextCrc: true });
  await assert.rejects(f.adapter.decrypt({
    ciphertext: Buffer.from('mock-ciphertext').toString('base64'),
    keyVersion
  }, identity), /integrity/);
});

test('rejects cross-operation identity and malformed ciphertext before KMS call', async () => {
  const f = fixture();
  await assert.rejects(f.adapter.decrypt({
    ciphertext: Buffer.from('mock-ciphertext').toString('base64'),
    keyVersion
  }, { ...identity, operationId: 'bad' }), /identity/);
  await assert.rejects(f.adapter.decrypt({
    ciphertext: 'not base64!',
    keyVersion
  }, identity), /record/);
  assert.equal(f.decryptedRequest, undefined);
});

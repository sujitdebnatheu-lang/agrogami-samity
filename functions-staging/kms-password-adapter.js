'use strict';

const { isValidIdentity, makeAdditionalAuthenticatedData } = require('./recovery-contract');

const KEY_VERSION_RE = /^projects\/agrogami-test\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]+\/cryptoKeys\/[A-Za-z0-9_-]+\/cryptoKeyVersions\/[1-9][0-9]*$/;
const KEY_RE = /^projects\/agrogami-test\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]+\/cryptoKeys\/[A-Za-z0-9_-]+$/;

function createKmsPasswordAdapter({ client, crc32c, keyName }) {
  if (!client || typeof client.encrypt !== 'function' || typeof client.decrypt !== 'function' ||
      !crc32c || typeof crc32c.calculate !== 'function' ||
      typeof keyName !== 'string' || !KEY_RE.test(keyName)) {
    throw new TypeError('Invalid staging Cloud KMS adapter configuration.');
  }

  function buildAad(identity) {
    if (!isValidIdentity(identity)) throw new TypeError('Invalid staging password-reset identity.');
    return makeAdditionalAuthenticatedData(identity);
  }

  async function encrypt(temporaryPassword, identity) {
    if (typeof temporaryPassword !== 'string' || temporaryPassword.length < 16) {
      throw new TypeError('Invalid temporary credential.');
    }
    const plaintext = Buffer.from(temporaryPassword, 'utf8');
    const aad = buildAad(identity);
    let response;
    try {
      [response] = await client.encrypt({
        name: keyName,
        plaintext,
        plaintextCrc32c: { value: crc32c.calculate(plaintext) },
        additionalAuthenticatedData: aad,
        additionalAuthenticatedDataCrc32c: { value: crc32c.calculate(aad) }
      });
    } catch (_) {
      throw new Error('Cloud KMS encryption failed.');
    }
    if (!response || !response.verifiedPlaintextCrc32c ||
        !response.verifiedAdditionalAuthenticatedDataCrc32c ||
        !Buffer.isBuffer(response.ciphertext) ||
        !response.ciphertext.length ||
        Number(response.ciphertextCrc32c?.value) !== crc32c.calculate(response.ciphertext) ||
        typeof response.name !== 'string' || !KEY_VERSION_RE.test(response.name) ||
        !response.name.startsWith(keyName + '/cryptoKeyVersions/')) {
      throw new Error('Cloud KMS encryption integrity or key-version verification failed.');
    }
    return {
      ciphertext: response.ciphertext.toString('base64'),
      keyVersion: response.name
    };
  }

  async function decrypt(record, identity) {
    if (!record || !KEY_VERSION_RE.test(record.keyVersion || '') ||
        !record.keyVersion.startsWith(keyName + '/cryptoKeyVersions/') ||
        typeof record.ciphertext !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.ciphertext)) {
      throw new TypeError('Invalid encrypted staging credential record.');
    }
    const ciphertext = Buffer.from(record.ciphertext, 'base64');
    if (!ciphertext.length || ciphertext.toString('base64') !== record.ciphertext) {
      throw new TypeError('Invalid encrypted staging credential encoding.');
    }
    const aad = buildAad(identity);
    let response;
    try {
      [response] = await client.decrypt({
        name: record.keyVersion,
        ciphertext,
        ciphertextCrc32c: { value: crc32c.calculate(ciphertext) },
        additionalAuthenticatedData: aad,
        additionalAuthenticatedDataCrc32c: { value: crc32c.calculate(aad) }
      });
    } catch (_) {
      throw new Error('Cloud KMS decryption failed.');
    }
    if (!response || !response.verifiedCiphertextCrc32c ||
        !response.verifiedAdditionalAuthenticatedDataCrc32c ||
        !Buffer.isBuffer(response.plaintext) ||
        Number(response.plaintextCrc32c?.value) !== crc32c.calculate(response.plaintext)) {
      throw new Error('Cloud KMS decryption integrity verification failed.');
    }
    const plaintext = response.plaintext.toString('utf8');
    if (Buffer.from(plaintext, 'utf8').compare(response.plaintext) !== 0 || plaintext.length < 16) {
      throw new Error('Cloud KMS returned an invalid temporary credential.');
    }
    return plaintext;
  }

  return Object.freeze({ encrypt, decrypt });
}

module.exports = { createKmsPasswordAdapter };

'use strict';

const crypto = require('node:crypto');

/** Hash a session token for storage; the raw token is never persisted. */
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** A random hex token (session ids, CSRF tokens). Callers store
 *  only its hash (see hashToken) and hand the raw value to the
 *  client exactly once. */
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = { hashToken, randomToken };

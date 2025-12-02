'use strict'

const OTPAuth = require('otpauth')
const config = require('../config')

/**
 * Generate Base32 Secret
 * @returns {string}
 */
function generateBase32Secret () {
  const secret = new OTPAuth.Secret()
  return secret.base32
}

/**
 * Register OTP
 * @param {string} username     Account identifier
 * @param {string} base32Secret Arbitrary key encoded in Base32.
 * @param {number} validPeriod  Interval of time for which a token is valid, in seconds. Default is 30.
 * @returns {object}
 */
function _register (username, base32Secret, validPeriod) {
  return new OTPAuth.TOTP({
    // Provider or service the account is associated with.
    issuer: config.siteName,
    // Account identifier.
    label: username,
    // Algorithm used for the HMAC function.
    algorithm: 'SHA1',
    // Length of the generated tokens.
    digits: 6,
    // Interval of time for which a token is valid, in seconds.
    period: validPeriod,
    // Arbitrary key encoded in Base32.
    secret: base32Secret
  })
}

/**
 * Generate OTP number
 * @param {string} username     Account identifier
 * @param {string} secret       Arbitrary key encoded in Base32.
 * @param {number} validPeriod  Interval of time for which a token is valid, in seconds. Default is 30.
 * @returns {string}
 */
function generate (username, secret, validPeriod) {
  validPeriod = (validPeriod === undefined ? 30 : validPeriod)
  const totp = _register(username, secret, validPeriod)
  return totp.generate()
}

/**
 * Get remaining seconds of OTP code before expires.
 * @param {string} username     Account identifier
 * @param {string} secret       Arbitrary key encoded in Base32.
 * @param {number} validPeriod  Interval of time for which a token is valid, in seconds. Default is 30.
 * @returns {number}
 */
function getRemainingSeconds (username, secret, validPeriod) {
  validPeriod = (validPeriod === undefined ? 30 : validPeriod)
  const totp = _register(username, secret, validPeriod)
  return (totp.period * (1 - ((Date.now() / 1000 / totp.period) % 1))) | 0
}

/**
 * Get formatted URI
 * @param {string} username     Account identifier
 * @param {string} secret       Arbitrary key encoded in Base32.
 * @param {number} validPeriod  Interval of time for which a token is valid, in seconds. Default is 30.
 * @returns {string}
 */
function getURI (username, secret, validPeriod) {
  validPeriod = (validPeriod === undefined ? 30 : validPeriod)
  const totp = _register(username, secret, validPeriod)
  return totp.toString()
}

/**
 * Get TOTP Object from uri
 * @param {string} uri  Formatted URI
 * @returns {object}
 */
function getTOTPFromURI (uri) {
  return OTPAuth.URI.parse(uri)
}

module.exports = {
  generate,
  getRemainingSeconds,
  getURI,
  getTOTPFromURI,
  generateBase32Secret
}

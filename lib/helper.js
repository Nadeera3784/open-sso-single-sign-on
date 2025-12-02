// For performance reason, I should allow no-useless-escape
/* eslint no-useless-escape:0 */
'use strict'

const md5 = require('md5')
const config = require('../config')
const crypto = require('crypto')

/**
 * Copyright Format
 * @param {integer} startYear this is the start year
 * @returns {string}
 */
function copyrightYear (startYear) {
  let year = ''
  const startyear = startYear
  const yearnow = new Date().getFullYear()
  if (startyear >= yearnow) {
    year = startyear
  } else {
    year = startyear + ' - ' + yearnow
  }
  return year
}

/**
 * Auto Generate Etag
 * @param {integer} afterNumHour value to generate after number hour
 * @returns {string}
 */
function autoEtag (afterNumHour) {
  if (afterNumHour >= 24) afterNumHour = 24
  const dt = new Date()
  const dd = ('0' + dt.getDate()).slice(-2)
  const mm = ('0' + (dt.getMonth() + 1)).slice(-2)
  const yy = dt.getFullYear()
  const fix = yy + '-' + mm + '-' + dd
  const rate = dt.getHours()
  const maxhour = 24
  const intervalhour = afterNumHour
  let n = 0
  for (let i = 0; i <= maxhour; i += intervalhour) {
    if (i <= rate) {
      n++
    }
  }
  return fix + n
}

/**
 * Generate avatar from Gravatar
 * @param {string} email
 * @returns {string}
 */
function generateAvatar (email) {
  return 'https://gravatar.com/avatar/' + md5(email)
}

/**
 * Get variable from config with backwards support if not exists
 * @param {string} path       The structure config
 * @param {any} defaultValue  Force return default value if not exists
 * @returns {any}
 */
function getConfig (path, defaultValue) {
  // Split the path into an array of keys, handling both dot and bracket notations
  const keys = path.split(/[\.\[\]\'\"]/).filter(key => key.length)

  // Start with the base object
  let result = config

  // Iterate over the keys to access nested properties
  for (const key of keys) {
    // If the key doesn't exist in the object, return null
    if (result == null || result[key] === undefined) {
      return (defaultValue !== undefined ? defaultValue : null)
    }
    // Move to the next level in the object
    result = result[key]
  }

  return result
}

/**
 * Extract URL Origin
 * @param {string} url  URL
 * @returns {string}
 */
function extractOrigin (url) {
  if (url) {
    try {
      return new URL(url).origin
    } catch {
      return ''
    }
  }
  return ''
}

/**
 * Determine origin is whitelisted
 * @param {string} origin       // Origin url
 * @param {array} arrWhitelist  // List of whitelist url
 * @returns {boolean}
 */
function isWhitelisted (origin, arrWhitelist) {
  return arrWhitelist.some(whitelistedUrl => whitelistedUrl === origin)
}

/**
 * Determine local ip address
 * @param {string} ip   ip address
 * @returns {boolean}
 */
function isLocalIp (ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('172.') || ip === 'localhost'
};

/**
 * Generate HMAC+SHA256+HEX Signature
 * @param {string} secret   your secret key
 * @param {string} payload  payload data
 * @returns {string}
 */
function generateSignature (secret, payload) {
  return crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex')
}

/**
 * Validate Username as RFC5321
 * @param {string} str    Text to validate
 * @returns {boolean}
 */
function validateUsername (str) {
  // Regular expression to match the allowed characters
  // - lowercase
  // - alphanumeric
  // - underscore
  // - dot
  // - plus
  // - min length 3
  // - max length 64
  const regex = /^[a-z0-9_.+]{3,64}$/
  // Check if the string matches the regex
  if (!regex.test(str)) {
    return false
  }
  return true
}

/**
 * Validate Email as RFC5321
 * @param {string} email  Email Address
 * @returns {boolean}
 */
function validateEmail (email) {
  // Regular expression to match a standard email address format
  // - Ensures local part is 1-64 characters long
  // - lowercase
  // - alphanumeric
  // - underscore
  // - dot
  // - plus
  // - min length 7
  // - max length 64
  const regex = /^(?=.{1,64}@)[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,}$/
  // Check if the email matches the regex
  if (!regex.test(email)) {
    return false
  }
  return true
}

module.exports = {
  copyrightYear,
  autoEtag,
  generateAvatar,
  getConfig,
  extractOrigin,
  isWhitelisted,
  isLocalIp,
  generateSignature,
  validateUsername,
  validateEmail
}

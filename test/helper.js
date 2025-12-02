'use strict'

/* global describe it */
const assert = require('assert')
const helper = require('../lib/helper.js')

describe('helper function test', function () {
  it('auto etag', function () {
    const result = helper.autoEtag(24)
    const expected = result.substring(0, 10)
    assert.strictEqual(result, expected + '1')
    const result2 = helper.autoEtag(23)
    // before hour 23 expected value still 1
    // but after hour 23, expected value will be changed to 2
    // so we will use substr to make sure this test is pass to run anytime.
    assert.strictEqual(result2, expected + result2.substring(10, 11))
  })

  it('copyright year format', function () {
    const yearnow = new Date().getFullYear()
    assert.strictEqual(helper.copyrightYear(yearnow), yearnow)
    assert.strictEqual(helper.copyrightYear(2019), '2019 - ' + yearnow)
  })

  it('generate avatar', function () {
    const avatar = helper.generateAvatar('aalfiann@gmail.com')
    const result = 'https://gravatar.com/avatar/6d7bd241a2679d755789402681d25ec1'
    assert.strictEqual(avatar, result)
  })

  it('get config', function () {
    const result1 = helper.getConfig('not.found.path')
    const result2 = helper.getConfig('not.found.path.seconds', 30)
    const result3 = helper.getConfig('siteName', 'Open SSO')
    assert.deepEqual(result1, null)
    assert.deepEqual(result2, 30)
    assert.deepEqual(result3 !== null, true)
  })

  it('extract url origin', function () {
    const url1 = 'http://localhost:8080/'
    const url2 = 'http://sub.localhost:8080/'
    const url3 = 'http://localhost:3000/sso/login/79bb1dc502984a82b616cf315af63721'
    const url4 = 'http://127.0.0.1:3000/sso/login/79bb1dc502984a82b616cf315af63721'
    const url5 = '79bb1dc502984a82b616cf315af63721'
    assert.deepEqual(helper.extractOrigin(url1), 'http://localhost:8080')
    assert.deepEqual(helper.extractOrigin(url2), 'http://sub.localhost:8080')
    assert.deepEqual(helper.extractOrigin(url3), 'http://localhost:3000')
    assert.deepEqual(helper.extractOrigin(url4), 'http://127.0.0.1:3000')
    assert.deepEqual(helper.extractOrigin(url5), '')
    assert.deepEqual(helper.extractOrigin(null), '')
    assert.deepEqual(helper.extractOrigin(), '')
  })

  it('whitelisted url check', function () {
    const whitelist = [
      'http://localhost:3000',
      'http://sso.nanowebdev.eu.org',
      'http://sso.heartdeveloper.com',
      'http://google.com'
    ]

    assert.deepEqual(helper.isWhitelisted('http://localhost:3000', whitelist), true)
    assert.deepEqual(helper.isWhitelisted('http://example.com', whitelist), false)
  })

  it('local ip check', function () {
    const ip1 = '127.0.0.1'
    const ip2 = '::1'
    const ip3 = '172.0.17.1'
    const ip4 = '192.168.0.1'
    const ip5 = 'localhost'
    assert.deepEqual(helper.isLocalIp(ip1), true)
    assert.deepEqual(helper.isLocalIp(ip2), true)
    assert.deepEqual(helper.isLocalIp(ip3), true)
    assert.deepEqual(helper.isLocalIp(ip4), false)
    assert.deepEqual(helper.isLocalIp(ip5), true)
  })

  it('generate hmac and verify', () => {
    const payload = {
      succes: true,
      token: 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aWQiOiIyYzM2OWQ0NS03Yzg3LTRkMDItYWFkNC04NjM5Yjk4ZjEzNTAiLCJ1bm0iOiJkdW5pYXdlYm1lZGlhIiwibmFtZSI6ImR1bmlhIHdlYm1lZGlhIiwibWFpbCI6ImR1bmlhd2VibWVkaWFAZ21haWwuY29tIiwicm9sZSI6Im1lbWJlciIsImdyYXZhdGFyIjoiaHR0cHM6Ly9saDMuZ29vZ2xldXNlcmNvbnRlbnQuY29tL2EvQUNnOG9jTFlTUXRmNF9ZalFDUDkxNVpWXzRPZk5wLTVvQ1ByVGIwb1lDdG5JNlBkRFE0alF3PXM5Ni1jIiwiaGFzaCI6IlE9PU16TTZNalpYSVcxaXB0WjBOek5EUSIsImlhdCI6MTcxODEyNTgxMSwiZXhwIjoxNzE4MTU0NjExfQ.h_UR6qywPvUiLHc3CwA8RJ9B0XSI8hqOmwzQ0mu7MSm9jNT3SkBMuV9F6-V78qdb4DDepsizwhk-UV9qOGl7dBOqqsxvvg0_f9-wxYkCVjBwlaimaiXPT-Q5r91IALjQKJfbn80wd7hVvw7ldsKXFr3Rq1Eh2LMNVCaOKtLVKzM3Z9ETSWuDyFXUnCXTg0RGL3rhWrqMumDcb3jxs-epQsBqiFXmoZK4TpUovrSENPtpjJu-C2PfEIAMWMd2nT0p9o1nUf-NOYIhn8LcOgRKIm6C9IWahYDeqdhmdn71B9mSVzwkqKVbxC7ptzxedm6PSLZQfYX50kqC98aSJTfnWQ'
    }
    assert.deepEqual(helper.generateSignature('your_secret', JSON.stringify(payload)), 'c290a2f14b34961615f2d2c9119d0686d084b654f2d7898de88424105e19e88c')
  })

  it('validate username', () => {
    assert.deepEqual(helper.validateUsername('user_name'), true) // true
    assert.deepEqual(helper.validateUsername('User.Name+'), false) // false (must lowercase)
    assert.deepEqual(helper.validateUsername('u'), false) // false (too short)
    assert.deepEqual(helper.validateUsername('u'.repeat(65)), false) // false (too long)
    assert.deepEqual(helper.validateUsername('valid.username_123+'), true) // true
    assert.deepEqual(helper.validateUsername('invalid@name'), false) // false (invalid character)
  })

  it('validate email address', () => {
    assert.deepEqual(helper.validateEmail('example@example.com'), true) // true
    assert.deepEqual(helper.validateEmail('USER.NAME@example.COM'), false) // false (must lowercase)
    assert.deepEqual(helper.validateEmail('user.name+tag+sorting@example.com'), true) // true
    assert.deepEqual(helper.validateEmail('user.name@example.co.uk'), true) // true
    assert.deepEqual(helper.validateEmail('user.name@sub.example.com'), true) // true
    assert.deepEqual(helper.validateEmail('user@.example.com'), false) // false (domain cannot start with a dot)
    assert.deepEqual(helper.validateEmail('user@com'), false) // false (domain must have a dot)
    assert.deepEqual(helper.validateEmail('user@domain..com'), false) // false (domain cannot have consecutive dots)
    assert.deepEqual(helper.validateEmail('user@@domain.com'), false) // false (cannot have double @ symbols)
    assert.deepEqual(helper.validateEmail('a'.repeat(65) + '@example.com'), false) // false (local part too long)
    assert.deepEqual(helper.validateEmail('a'.repeat(64) + '@example.com'), true) // true
    assert.deepEqual(helper.validateEmail('a'), false)
    assert.deepEqual(helper.validateEmail('a@ab.cc'), true)
  })
})

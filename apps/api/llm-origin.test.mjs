import test from 'node:test'
import assert from 'node:assert/strict'
import { apiOriginOf } from './llm.js'

test('账号 API 默认使用 HTTPS 回源', () => {
  assert.equal(apiOriginOf({}), 'https://origin.bupt-empty-classrom.top')
})

test('显式 HTTPS 的 API_ORIGIN 原样保留', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'https://api.example.com/' }), 'https://api.example.com')
})

test('公网 HTTP 源站被拒绝，不能明文转发凭据', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'http://origin.example.com' }), '')
  assert.equal(apiOriginOf({ API_ORIGIN: 'http://8.160.176.215' }), '')
})

test('本机 HTTP 只有显式放开调试时才允许', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'http://127.0.0.1:8787' }), '')
  assert.equal(apiOriginOf({
    API_ORIGIN: 'http://127.0.0.1:8787',
    ALLOW_INSECURE_API_ORIGIN: 'true'
  }), 'http://127.0.0.1:8787')
})

test('非法 API_ORIGIN 返回空串，调用方拒绝转发', () => {
  assert.equal(apiOriginOf({ API_ORIGIN: 'not-a-url' }), '')
})
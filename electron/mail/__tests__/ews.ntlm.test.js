/**
 * NTLM sign-in over HTTP, end to end through electron/mail/http.js (and the
 * phones' HTTPS in the Rust mail core, when its test harness is built), against
 * a small HTTPS server that checks NTLMv2 the way Exchange does: one
 * handshake per connection, the response computed from the password, and
 * Extended Protection (the response bound to the server's certificate).
 *
 * The NTLM arithmetic itself is checked against Microsoft's test vectors in
 * app/mail/transports/ews/__tests__/ntlm.test.js; this checks the flow.
 */
import { execSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEwsTransport } from '../../../app/mail/transports/ews/ews.js'
import { hmacMd5 } from '../../../app/mail/transports/ews/hash.js'
import {
  channelBindingHash,
  fromBase64,
  ntowfv2,
  toBase64,
} from '../../../app/mail/transports/ews/ntlm.js'
import { createHttp } from '../http.js'
import { coreHttpFor, harnessBuilt } from '../../../app/mail/transports/__tests__/harnessCore.js'

const PASSWORD = 'Correct-horse-1'
const dir = mkdtempSync(join(tmpdir(), 'ntlm-'))
execSync(
  `openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost ` +
    `-keyout ${dir}/key.pem -out ${dir}/cert.pem 2>/dev/null`,
)
const cert = readFileSync(`${dir}/cert.pem`, 'utf8')
const key = readFileSync(`${dir}/key.pem`, 'utf8')
const endPoint = new Uint8Array(createHash('sha256').update(new X509Certificate(cert).raw).digest())

const utf16 = (s) => Buffer.from(s, 'utf16le')
const serverChallenge = Buffer.from('0123456789abcdef', 'hex')

function challengeMessage() {
  const pair = (id, value) => {
    const b = Buffer.alloc(4 + value.length)
    b.writeUInt16LE(id, 0)
    b.writeUInt16LE(value.length, 2)
    value.copy(b, 4)
    return b
  }
  const time = Buffer.alloc(8)
  time.writeBigUInt64LE(BigInt(Date.now()) * 10000n + 116444736000000000n)
  const info = Buffer.concat([
    pair(2, utf16('CORP')),
    pair(1, utf16('EXCH01')),
    pair(7, time),
    Buffer.alloc(4),
  ])
  const msg = Buffer.alloc(48)
  msg.write('NTLMSSP\0', 0, 'latin1')
  msg.writeUInt32LE(2, 8)
  msg.writeUInt32LE(0xe28a8235, 20)
  serverChallenge.copy(msg, 24)
  msg.writeUInt16LE(info.length, 40)
  msg.writeUInt16LE(info.length, 42)
  msg.writeUInt32LE(48, 44)
  return Buffer.concat([msg, info]).toString('base64')
}

/** Check an AUTHENTICATE message as a server would. Returns a reason or null. */
function check(type3) {
  const msg = Buffer.from(type3, 'base64')
  if (msg.readUInt32LE(8) !== 3) return 'not type 3'
  const field = (i) =>
    msg.subarray(
      msg.readUInt32LE(16 + i * 8),
      msg.readUInt32LE(16 + i * 8) + msg.readUInt16LE(12 + i * 8),
    )
  const domain = field(2).toString('utf16le')
  const user = field(3).toString('utf16le')
  const nt = field(1)
  const blob = nt.subarray(16)
  const expected = hmacMd5(
    ntowfv2(PASSWORD, user, domain),
    new Uint8Array(serverChallenge),
    new Uint8Array(blob),
  )
  if (Buffer.compare(Buffer.from(expected), nt.subarray(0, 16)) !== 0) return 'wrong password'
  // AV pairs start after the 28-byte blob header.
  const pairs = new Map()
  for (let o = 28; o + 4 <= blob.length;) {
    const id = blob.readUInt16LE(o)
    const len = blob.readUInt16LE(o + 2)
    if (id === 0) break
    pairs.set(id, blob.subarray(o + 4, o + 4 + len))
    o += 4 + len
  }
  const binding = pairs.get(10)
  if (!binding || Buffer.compare(binding, Buffer.from(channelBindingHash(endPoint))) !== 0)
    return 'no channel binding'
  if (pairs.get(9)?.toString('utf16le') !== 'HTTP/localhost') return 'wrong service name'
  return null
}

const soap = (body) =>
  '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
  'xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">' +
  `<s:Body>${body}</s:Body></s:Envelope>`

function answer(request) {
  const op = request.match(/<m:(\w+)/)?.[1]
  if (op === 'GetFolder') {
    const ids = [
      ...request.matchAll(/DistinguishedFolderId Id="(\w+)"|FolderId Id="([^"]+)"/g),
    ].map((m) => m[1] ?? m[2])
    const messages = ids
      .map(
        (id) =>
          `<m:GetFolderResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode><m:Folders><t:Folder><t:FolderId Id="f-${id.replace(/^f-/, '')}"/><t:TotalCount>0</t:TotalCount><t:UnreadCount>0</t:UnreadCount></t:Folder></m:Folders></m:GetFolderResponseMessage>`,
      )
      .join('')
    return soap(
      `<m:GetFolderResponse><m:ResponseMessages>${messages}</m:ResponseMessages></m:GetFolderResponse>`,
    )
  }
  if (op === 'FindFolder') {
    const folder = (id, name) =>
      `<t:Folder><t:FolderId Id="f-${id}"/><t:ParentFolderId Id="f-msgfolderroot"/><t:FolderClass>IPF.Note</t:FolderClass><t:DisplayName>${name}</t:DisplayName></t:Folder>`
    return soap(
      '<m:FindFolderResponse><m:ResponseMessages><m:FindFolderResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>' +
        `<m:RootFolder IncludesLastItemInRange="true"><t:Folders>${folder('inbox', 'Inbox')}${folder('sentitems', 'Sent Items')}</t:Folders></m:RootFolder>` +
        '</m:FindFolderResponseMessage></m:ResponseMessages></m:FindFolderResponse>',
    )
  }
  return soap(
    '<s:Fault><faultcode>s:Client</faultcode><faultstring>unexpected</faultstring></s:Fault>',
  )
}

const stats = { handshakes: 0, refused: [] }
const authenticated = new WeakSet()
let server
let port

beforeAll(async () => {
  server = https.createServer({ cert, key, keepAlive: true }, (req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const socket = req.socket
      const header = req.headers.authorization ?? ''
      if (!authenticated.has(socket)) {
        const [, scheme, token] = header.match(/^(NTLM|Negotiate) (\S+)$/) ?? []
        if (!token) {
          res.writeHead(401, { 'WWW-Authenticate': ['Negotiate', 'NTLM'], 'Content-Length': 0 })
          return res.end()
        }
        const type = Buffer.from(token, 'base64').readUInt32LE(8)
        if (type === 1) {
          res.writeHead(401, {
            'WWW-Authenticate': `${scheme} ${challengeMessage()}`,
            'Content-Length': 0,
          })
          return res.end()
        }
        const problem = check(token)
        if (problem) {
          stats.refused.push(problem)
          res.writeHead(401, { 'WWW-Authenticate': ['Negotiate', 'NTLM'], 'Content-Length': 0 })
          return res.end()
        }
        stats.handshakes++
        authenticated.add(socket)
      }
      const xml = answer(body)
      res.writeHead(200, {
        'Content-Type': 'text/xml; charset=utf-8',
        'Content-Length': Buffer.byteLength(xml),
      })
      res.end(xml)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
})

afterAll(() => server?.close())

const transport = (password = PASSWORD, httpFor = createHttp) => {
  const incoming = {
    ewsUrl: `https://localhost:${port}/EWS/Exchange.asmx`,
    username: 'CORP\\ana',
    trustedCertificate: cert,
  }
  return createEwsTransport(
    { incoming, auth: { method: 'password', password } },
    { http: httpFor({ ...incoming, host: 'localhost' }) },
  )
}

describe.each([['desktop', createHttp], ...(harnessBuilt() ? [['mail core', coreHttpFor]] : [])])(
  'NTLM over HTTPS (%s)',
  (_name, httpFor) => {
    it('signs in once per connection, bound to the certificate', async () => {
      stats.handshakes = 0
      stats.refused = []
      const t = transport(PASSWORD, httpFor)
      await t.connect()
      await t.listFolders()
      await t.status('INBOX')
      expect(stats.refused).toEqual([])
      expect(stats.handshakes).toBe(1)
      await t.close()
    })

    it('signs in again when the server drops the connection', async () => {
      stats.handshakes = 0
      const t = transport(PASSWORD, httpFor)
      await t.connect()
      server.closeAllConnections()
      await new Promise((r) => setTimeout(r, 50))
      await t.status('INBOX')
      expect(stats.refused).toEqual([])
      expect(stats.handshakes).toBe(2)
      await t.close()
    })

    it('reports a wrong password as AUTH_FAILED', async () => {
      stats.refused = []
      await expect(transport('wrong', httpFor).connect()).rejects.toMatchObject({
        code: 'AUTH_FAILED',
      })
      expect(stats.refused).toContain('wrong password')
    })

    it('encodes tokens the server can read', () => {
      expect(toBase64(fromBase64('TlRMTVNTUAABAAAA'))).toBe('TlRMTVNTUAABAAAA')
    })
  },
)

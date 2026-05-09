require('dotenv').config();
const express = require('express');
const https = require('https');
const fs = require('fs');
const crypto = require('crypto');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const cors = require('cors');

const WebSocket = require('ws');
const protobuf = require('protobufjs');

const app = express();
let root;
let PriceUpdate;
let SubscriptionRequest;

const options = {
  key: fs.readFileSync('key.pem'),
  cert: fs.readFileSync('cert.pem'),
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  ciphers: 'AES128-SHA:AES256-SHA:RSA-AES128-GCM-SHA256',
  honorCipherOrder: true
};

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: true,
  cookie: {
    secure: true,
    sameSite: 'none'
  }
});

app.use(cors({
  origin: 'https://localhost:5173',
  credentials: true
}));
app.use(cookieParser());
app.use(express.json());
app.use(sessionMiddleware);

app.get('/login', (req, res) => {
  const authUrl = `${process.env.CASDOOR_ENDPOINT}/login/oauth/authorize?` +
    new URLSearchParams({
      client_id: process.env.CLIENT_ID,
      response_type: 'code',
      redirect_uri: process.env.REDIRECT_URI,
      scope: 'openid profile email',
      state: 'state_placeholder'
    }).toString();
  res.redirect(authUrl);
});

app.get('/callback', async (req, res) => {
  const { code } = req.query;
  if (!code) return res.status(400).json({ error: 'No code provided' });

  try {
    const tokenResponse = await fetch(`${process.env.CASDOOR_ENDPOINT}/api/login/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env.CLIENT_ID,
        client_secret: process.env.CLIENT_SECRET,
        code: code,
        redirect_uri: process.env.REDIRECT_URI
      })
    });

    const tokens = await tokenResponse.json();
    if (tokens.error) {
      return res.status(400).json(tokens);
    }

    const [headerB64, payloadB64, signatureB64] = tokens.id_token.split('.');
    const jwksRes = await fetch(`${process.env.CASDOOR_ENDPOINT}/.well-known/jwks`);
    const { keys } = await jwksRes.json();

    const publicKey = crypto.createPublicKey({ key: keys[0], format: 'jwk' });
    const verify = crypto.createVerify('RSA-SHA256');
    verify.update(`${headerB64}.${payloadB64}`);

    if (!verify.verify(publicKey, signatureB64, 'base64url')) {
      return res.status(401).json({ error: 'Invalid signature' });
    }

    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
    if (claims.exp < Date.now() / 1000) return res.status(401).json({ error: 'Expired' });

    req.session.user = claims;
    res.cookie('auth_token', req.sessionID, { httpOnly: true, secure: true, sameSite: 'none' });
    res.redirect('https://localhost:5173');
  } catch (error) {
    console.error('Auth error:', error);
    res.status(500).json({ error: 'Authentication failed' });
  }
});

app.get('/user-info', (req, res) => {
  if (req.session.user) {
    res.json(req.session.user);
  } else {
    res.status(401).json({ error: 'Unauthorized' });
  }
});

const PORT = process.env.PORT || 3000;
const server = https.createServer(options, app);
const wss = new WebSocket.Server({ noServer: true });

const BINANCE_WS_URL = 'wss://stream.binance.com:9443/ws';
const trackedCoins = ['btcusdt', 'ethusdt', 'bnbusdt', 'solusdt', 'xrpusdt'];
const binanceWs = new WebSocket(`${BINANCE_WS_URL}/${trackedCoins.map(c => `${c}@ticker`).join('/')}`);

binanceWs.on('message', (data) => {
  if (!PriceUpdate) return;
  const msg = JSON.parse(data);
  if (msg.e === '24hrTicker') {
    const update = {
      symbol: msg.s,
      price: msg.c,
      timestamp: Date.now()
    };

    const buffer = PriceUpdate.encode(PriceUpdate.create(update)).finish();

    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN && 
          client.subscriptions && 
          client.subscriptions.includes(msg.s.toLowerCase())) {
        client.send(buffer);
      }
    });
  }
});

server.on('upgrade', (request, socket, head) => {
  cookieParser()(request, {}, () => {
    sessionMiddleware(request, {}, () => {
      if (!request.session.user) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    });
  });
});

wss.on('connection', (ws, request) => {
  console.log(`New WS connection: ${request.session.user.name}`);
  ws.subscriptions = [];

  ws.on('message', (data) => {
    try {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const decoded = SubscriptionRequest.decode(buffer);
      ws.subscriptions = (decoded.symbols || []).map(s => s.toLowerCase());
      console.log(`User ${request.session.user.name} subscriptions: [${ws.subscriptions}]`);
    } catch (e) {
      ws.subscriptions = [];
      console.error('Failed to decode, cleared subs:', e);
    }
  });
});

protobuf.load("messages.proto", (err, r) => {
  if (err) throw err;
  root = r;
  PriceUpdate = root.lookupType("PriceUpdate");
  SubscriptionRequest = root.lookupType("SubscriptionRequest");

  server.listen(PORT, () => {
    console.log(`HTTPS/WSS Server running at https://localhost:${PORT}`);
  });
});


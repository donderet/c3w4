import React, { useEffect, useState, useRef } from 'react';
import axios from 'axios';
import protobuf from 'protobufjs';

function App() {
  const [userInfo, setUserInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [prices, setPrices] = useState({});
  const [subscriptions, setSubscriptions] = useState(['BTCUSDT', 'ETHUSDT']);
  const [wsStatus, setWsStatus] = useState('Disconnected');
  const ws = useRef(null);
  const PriceUpdate = useRef(null);
  const SubscriptionRequest = useRef(null);

  useEffect(() => {
    let active = true;

    const init = async () => {
      try {
        const [userRes, protoRoot] = await Promise.all([
          axios.get('https://localhost:8443/user-info', { withCredentials: true }),
          protobuf.load("/messages.proto")
        ]);

        if (!active) return;

        setUserInfo(userRes.data);
        setLoading(false);

        PriceUpdate.current = protoRoot.lookupType("PriceUpdate");
        SubscriptionRequest.current = protoRoot.lookupType("SubscriptionRequest");

        connectWS(active);
      } catch (err) {
        if (!active) return;
        console.error('Init error:', err);
        setLoading(false);
      }
    };

    init();

    return () => {
      active = false;
      if (ws.current) ws.current.close();
    };
  }, []);

  const connectWS = (isActive) => {
    if (!isActive) return;
    setWsStatus('Connecting...');
    const socket = new WebSocket('wss://localhost:8443');
    socket.binaryType = 'arraybuffer';

    socket.onopen = () => {
      setWsStatus('Connected');
      sendSubscription(socket, subscriptions);
    };

    socket.onmessage = (event) => {
      const buffer = new Uint8Array(event.data);
      const message = PriceUpdate.current.decode(buffer);
      setPrices(prev => ({
        ...prev,
        [message.symbol]: {
          price: message.price,
          time: new Date(Number(message.timestamp)).toLocaleTimeString()
        }
      }));
    };

    socket.onclose = () => {
      setWsStatus('Disconnected');
      setTimeout(connectWS, 3000);
    };

    socket.onerror = (err) => {
      console.error('WS Error:', err);
      setWsStatus('Error');
    };

    ws.current = socket;
  };

  const sendSubscription = (socket, symbols) => {
    if (socket && socket.readyState === WebSocket.OPEN && SubscriptionRequest.current) {
      const payload = { symbols };
      const buffer = SubscriptionRequest.current.encode(SubscriptionRequest.current.create(payload)).finish();
      socket.send(buffer);
    }
  };

  const handleLogin = () => {
    window.location.href = 'https://localhost:8443/login';
  };

  const toggleSubscription = (coin) => {
    const newSubs = subscriptions.includes(coin)
      ? subscriptions.filter(c => c !== coin)
      : [...subscriptions, coin];
    setSubscriptions(newSubs);
    sendSubscription(ws.current, newSubs);
  };

  if (loading) return <div>Loading...</div>;

  return (
    <div style={{ padding: '20px', fontFamily: 'sans-serif' }}>

      {!userInfo ? (
        <div>
          <p>Please log in to continue.</p>
          <button onClick={handleLogin}>Login with OIDC</button>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: '40px' }}>
          <div>
            <h3>Subscriptions</h3>
            {['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT'].map(coin => (
              <div key={coin}>
                <label>
                  <input
                    type="checkbox"
                    checked={subscriptions.includes(coin)}
                    onChange={() => toggleSubscription(coin)}
                  />
                  {coin}
                </label>
              </div>
            ))}
            <p>Status: <b>{wsStatus}</b></p>
            <p>User: {userInfo.name}</p>
          </div>

          <div>
            <h3>Live Prices</h3>
            <table border="1" cellPadding="10">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Price</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(prices).map(([symbol, data]) => (
                  <tr key={symbol}>
                    <td>{symbol}</td>
                    <td>{parseFloat(data.price).toFixed(2)}</td>
                    <td>{data.time}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;

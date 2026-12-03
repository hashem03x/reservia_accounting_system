const crypto = require('crypto');

// Performance observability (3 Dec 2026). Every response carries an X-Request-Id (the caller's own,
// if it sent a well-formed one, so a frontend error can be traced to the backend log line), and any
// request slower than SLOW_REQUEST_MS (default 1000) or answered with a 5xx is logged as ONE
// structured JSON line. Deliberately minimal: method, path (no query string - it can carry search
// terms), status, duration and the request id - never a body, header, token or user data.
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS) || 1000;
const VALID_ID = /^[A-Za-z0-9_-]{8,64}$/;

module.exports = function requestTiming(req, res, next) {
  const incoming = req.headers['x-request-id'];
  const requestId = typeof incoming === 'string' && VALID_ID.test(incoming) ? incoming : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (ms < SLOW_REQUEST_MS && res.statusCode < 500) return;
    console.warn(
      JSON.stringify({
        type: res.statusCode >= 500 ? 'server_error' : 'slow_request',
        requestId,
        method: req.method,
        path: (req.originalUrl || req.url || '').split('?')[0],
        status: res.statusCode,
        ms: Math.round(ms),
      })
    );
  });
  next();
};

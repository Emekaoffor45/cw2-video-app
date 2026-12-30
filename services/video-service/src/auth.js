const jwt = require('jsonwebtoken');

// Checks the login token that user-service issued. Any service holding the same
// secret can verify it, so services never have to read each other's databases.
function requireLogin(secret) {
  return (req, res, next) => {
    const [scheme, token] = (req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token) return res.status(401).json({ error: 'Please sign in' });
    try {
      const claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: 'user-service' });
      req.user = { id: claims.sub, name: claims.name, role: claims.role };
    } catch {
      return res.status(401).json({ error: 'Your session is invalid or has expired' });
    }
    next();
  };
}

// Role-based access control (RBAC): only the named role may continue.
function requireRole(role) {
  return (req, res, next) => {
    if (req.user.role !== role) return res.status(403).json({ error: 'Only a ' + role + ' can do this' });
    next();
  };
}

module.exports = { requireLogin, requireRole };

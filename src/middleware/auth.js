const jwt = require('jsonwebtoken');

/**
 * Middleware de autenticação.
 * Valida o Bearer Token JWT emitido pelo Supabase,
 * e injeta `req.user` com { id, email } do usuário autenticado.
 */
module.exports = async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token de autenticação não fornecido.' });
    }

    const token = authHeader.split(' ')[1];

    if (!process.env.SUPABASE_JWT_SECRET) {
      throw new Error('SUPABASE_JWT_SECRET não configurado no servidor.');
    }

    // Verifica o JWT usando o secret do Supabase
    const decoded = jwt.verify(token, process.env.SUPABASE_JWT_SECRET, {
      algorithms: ['HS256'],
      audience: 'authenticated',
    });

    // Supabase coloca o user_id no campo "sub"
    if (!decoded.sub) {
      return res.status(401).json({ error: 'Token inválido: sem identificador de usuário.' });
    }

    req.user = {
      id:    decoded.sub,
      email: decoded.email || null,
      role:  decoded.role  || 'authenticated',
    };

    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expirado. Faça login novamente.', code: 'TOKEN_EXPIRED' });
    }
    if (err.name === 'JsonWebTokenError') {
      return res.status(401).json({ error: 'Token inválido.', code: 'TOKEN_INVALID' });
    }
    console.error('[AUTH]', err.message);
    return res.status(500).json({ error: 'Erro na autenticação.' });
  }
};

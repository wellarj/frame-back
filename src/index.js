require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const processRoutes = require('./routes/process');
const deleteRoutes  = require('./routes/delete');

const app  = express();
const PORT = process.env.PORT || 10000;

// ─── Security Middleware ───────────────────────────────────
app.use(helmet());

app.use(cors({
  origin: function(origin, callback) {
    // Permite qualquer origem (reflete a origem de volta).
    // Isso evita problemas com barras finais (trailing slashes) e facilita dev local/vercel.
    callback(null, true);
  },
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}));

// Rate limiting global
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas requisições. Tente novamente em 15 minutos.' },
});
app.use(limiter);

// Rate limiting mais restrito para processamento
const processLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 3,
  message: { error: 'Limite de processamentos atingido. Aguarde 1 minuto.' },
});

// ─── Body Parsing ──────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));
app.use(morgan('combined'));

// ─── Health Check ──────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'FrameVault Backend',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  });
});

// ─── Routes ────────────────────────────────────────────────
app.use('/api/process', processLimiter, processRoutes);
app.use('/api',         deleteRoutes);

// ─── 404 ───────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint não encontrado.' });
});

// ─── Error Handler ─────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[ERROR]', err);
  const status  = err.status  || 500;
  const message = err.message || 'Erro interno do servidor.';
  res.status(status).json({ error: message });
});

// ─── Start ─────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ FrameVault Backend rodando na porta ${PORT}`);
  console.log(`   CORS liberado para: ${process.env.FRONTEND_URL || '*'}`);
});

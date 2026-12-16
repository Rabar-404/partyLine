import 'dotenv/config';
import express from 'express';
import next from 'next';
import api from './api.js';

const dev = process.env.NODE_ENV !== 'production';
const nextApp = next({ dev, dir: process.cwd() });
const handleNext = nextApp.getRequestHandler();
const port = Number(process.env.PORT || 3000);

await nextApp.prepare();

const server = express();
server.use('/api', api);
server.use((req, res) => handleNext(req, res));
server.listen(port, '0.0.0.0', () => {
  console.log(`Partyline is running at http://localhost:${port}`);
});

import express, { Request, Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';
import { AccessToken } from 'livekit-server-sdk';
import dotenv from 'dotenv';

dotenv.config();

const execAsync = promisify(exec);
const app = express();
app.use(cors());
app.use(express.json());

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const OUTPUT_DIR = path.join(__dirname, '..', 'output');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const BACKING_TRACK = path.join(ASSETS_DIR, 'backing.mp3');

[UPLOADS_DIR, OUTPUT_DIR, ASSETS_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Multer storage: uploads/<roomId>/<participantId>.webm
const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const { roomId } = req.params as { roomId: string };
    const roomDir = path.join(UPLOADS_DIR, roomId);
    if (!fs.existsSync(roomDir)) fs.mkdirSync(roomDir, { recursive: true });
    cb(null, roomDir);
  },
  filename: (req, _file, cb) => {
    const { participantId } = req.params as { participantId: string };
    cb(null, `${participantId}.webm`);
  },
});
const upload = multer({ storage });

// POST /api/token
app.post('/api/token', async (req: Request, res: Response) => {
  const { roomName, participantName } = req.body as {
    roomName: string;
    participantName: string;
  };

  if (!roomName || !participantName) {
    res.status(400).json({ error: 'roomName and participantName are required' });
    return;
  }

  const at = new AccessToken(
    process.env.LIVEKIT_API_KEY!,
    process.env.LIVEKIT_API_SECRET!,
    { identity: participantName }
  );
  at.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
  });

  const token = await at.toJwt();
  res.json({ token, livekitUrl: process.env.LIVEKIT_URL });
});

// POST /api/upload/:roomId/:participantId
app.post(
  '/api/upload/:roomId/:participantId',
  upload.single('audio'),
  (req: Request, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: 'No audio file received' });
      return;
    }
    res.json({ success: true, file: req.file.filename });
  }
);

// POST /api/merge/:roomId
app.post('/api/merge/:roomId', async (req: Request, res: Response) => {
  const { roomId } = req.params;
  const roomDir = path.join(UPLOADS_DIR, roomId);

  if (!fs.existsSync(roomDir)) {
    res.status(404).json({ error: 'No recordings found for this room' });
    return;
  }

  const vocalFiles = fs
    .readdirSync(roomDir)
    .filter((f) => f.endsWith('.webm'))
    .map((f) => path.join(roomDir, f));

  if (vocalFiles.length === 0) {
    res.status(404).json({ error: 'No vocal recordings found' });
    return;
  }

  const outputFile = path.join(OUTPUT_DIR, `${roomId}_merged.mp3`);
  const tempFiles: string[] = [];

  try {
    // Chrome's MediaRecorder WebM files have Duration: N/A — amix cannot
    // determine stream length from them. Convert each to WAV first so FFmpeg
    // gets proper duration metadata before mixing.
    const convertedVocals: string[] = [];
    for (const webm of vocalFiles) {
      const wav = webm.replace('.webm', '_converted.wav');
      console.log(`Converting ${path.basename(webm)} → WAV`);
      await execAsync(
        `ffmpeg -y -i "${webm}" -ar 44100 -ac 2 -c:a pcm_s16le "${wav}"`
      );
      convertedVocals.push(wav);
      tempFiles.push(wav);
    }

    // Build ordered input list: backing track first, then converted vocals
    const orderedInputs: string[] = [];
    if (fs.existsSync(BACKING_TRACK)) {
      orderedInputs.push(BACKING_TRACK);
    }
    convertedVocals.forEach((f) => orderedInputs.push(f));

    const totalInputs = orderedInputs.length;
    const inputFlags = orderedInputs.map((f) => `-i "${f}"`).join(' ');

    // Explicit pad labels required — without them FFmpeg silently drops all
    // but the first input stream.
    const pads = orderedInputs.map((_, i) => `[${i}:a]`).join('');
    const filterComplex = `${pads}amix=inputs=${totalInputs}:duration=longest:normalize=0[out]`;
    const cmd = `ffmpeg -y ${inputFlags} -filter_complex "${filterComplex}" -map "[out]" -c:a libmp3lame -b:a 192k "${outputFile}"`;

    console.log('Running FFmpeg mix:', cmd);
    const { stderr } = await execAsync(cmd);
    console.log('FFmpeg done:', stderr.slice(-300));

    res.json({
      success: true,
      outputFile,
      downloadUrl: `/output/${roomId}_merged.mp3`,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('FFmpeg error:', message);
    res.status(500).json({ error: message });
  } finally {
    // Clean up temporary WAV files
    for (const tmp of tempFiles) {
      fs.unlink(tmp, () => {});
    }
  }
});

// Serve merged output files
app.use('/output', express.static(OUTPUT_DIR));

const PORT = process.env.PORT ?? 3001;
app.listen(PORT, () => {
  console.log(`Karaoke server running on http://localhost:${PORT}`);
  console.log(`Place your backing track at: ${BACKING_TRACK}`);
});

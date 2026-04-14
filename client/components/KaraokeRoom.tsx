'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { Room, RoomEvent } from 'livekit-client';

interface Props {
  roomName: string;
  participantName: string;
  token: string;
  livekitUrl: string;
  onLeave: () => void;
}

interface LyricLine {
  time: number; // seconds
  text: string;
}

// Parse "MM:SS.cs" (centiseconds) → seconds
function parseTime(t: string): number {
  const [minSec, cs = '0'] = t.split('.');
  const [min, sec] = minSec.split(':').map(Number);
  return min * 60 + sec + parseInt(cs, 10) / 100;
}

export default function KaraokeRoom({
  roomName,
  participantName,
  token,
  livekitUrl,
  onLeave,
}: Props) {
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Lyrics sync
  const lyricsRef = useRef<LyricLine[]>([]);
  const rafRef = useRef<number | null>(null);
  const lastActiveRef = useRef(-1);
  const lyricEls = useRef<(HTMLLIElement | null)[]>([]);

  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [activeLyricIndex, setActiveLyricIndex] = useState(-1);

  const [connected, setConnected] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [participants, setParticipants] = useState<string[]>([]);
  const [songStarted, setSongStarted] = useState(false);
  const [recording, setRecording] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [mergeUrl, setMergeUrl] = useState<string | null>(null);
  const [status, setStatus] = useState('Connecting...');
  const [countdown, setCountdown] = useState<number | null>(null);

  // Load lyrics from /lrc.json on mount
  useEffect(() => {
    fetch('/lrc.json')
      .then((r) => r.json())
      .then((data: { lyrics: Array<{ time: string; text: string }> }) => {
        const parsed = data.lyrics.map((l) => ({
          time: parseTime(l.time),
          text: l.text,
        }));
        lyricsRef.current = parsed;
        setLyrics(parsed);
        lyricEls.current = new Array(parsed.length).fill(null);
      })
      .catch((err) => console.error('Failed to load lrc.json:', err));
  }, []);

  // Auto-scroll active lyric into view whenever index changes
  useEffect(() => {
    if (activeLyricIndex >= 0) {
      lyricEls.current[activeLyricIndex]?.scrollIntoView({
        block: 'center',
        behavior: 'smooth',
      });
    }
  }, [activeLyricIndex]);

  // RAF loop — reads audio.currentTime and finds the active lyric
  const startLyricSync = useCallback(() => {
    const tick = () => {
      const audio = audioRef.current;
      if (!audio) return;

      const t = audio.currentTime;
      const lines = lyricsRef.current;

      let idx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time <= t) idx = i;
        else break;
      }

      if (idx !== lastActiveRef.current) {
        lastActiveRef.current = idx;
        setActiveLyricIndex(idx);
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const stopLyricSync = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  // Create the Audio object imperatively — avoids SSR/hydration timing issues
  useEffect(() => {
    const audio = new Audio('/backing.mp3');
    audio.preload = 'auto';
    audioRef.current = audio;
    return () => {
      audio.pause();
      audioRef.current = null;
    };
  }, []);

  // Prime the audio context during a user-gesture click
  const unlockAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio
      .play()
      .then(() => {
        audio.pause();
        audio.currentTime = 0;
        setAudioUnlocked(true);
      })
      .catch((err) => {
        console.error('Audio unlock failed — is backing.mp3 in client/public/?', err);
        setAudioUnlocked(true);
      });
  }, []);

  const updateParticipants = useCallback((room: Room) => {
    const names = [room.localParticipant.identity];
    room.remoteParticipants.forEach((p) => names.push(p.identity));
    setParticipants([...names]);
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.start(500);
      setRecording(true);
    } catch (err) {
      console.error('Microphone access denied:', err);
      setStatus('Error: Microphone access denied');
    }
  }, []);

  const scheduleSong = useCallback(
    (startAt: number) => {
      const delay = startAt - Date.now();
      if (delay < 0) {
        setStatus('Sync error: start time already passed');
        return;
      }

      setCountdown(Math.ceil(delay / 1000));
      countdownRef.current = setInterval(() => {
        const remaining = startAt - Date.now();
        if (remaining <= 0) {
          clearInterval(countdownRef.current!);
          setCountdown(null);
        } else {
          setCountdown(Math.ceil(remaining / 1000));
        }
      }, 100);

      setTimeout(async () => {
        if (countdownRef.current) clearInterval(countdownRef.current);
        setCountdown(null);

        if (audioRef.current) {
          audioRef.current.currentTime = 0;
          try {
            await audioRef.current.play();
          } catch (e) {
            console.warn('Audio play failed:', e);
          }
        }

        // Start lyrics sync loop
        startLyricSync();

        await startRecording();
        setSongStarted(true);
        setStatus('Singing — recording in progress');
      }, delay);
    },
    [startRecording, startLyricSync]
  );

  useEffect(() => {
    const room = new Room();
    roomRef.current = room;
    const decoder = new TextDecoder();

    room
      .on(RoomEvent.Connected, () => {
        setConnected(true);
        updateParticipants(room);
        setStatus('Connected — waiting for participants');
      })
      .on(RoomEvent.ParticipantConnected, () => updateParticipants(room))
      .on(RoomEvent.ParticipantDisconnected, () => updateParticipants(room))
      .on(RoomEvent.DataReceived, (payload: Uint8Array) => {
        try {
          const msg = JSON.parse(decoder.decode(payload)) as {
            type: string;
            startAt: number;
          };
          if (msg.type === 'start-song') scheduleSong(msg.startAt);
        } catch {
          // ignore malformed messages
        }
      })
      .on(RoomEvent.Disconnected, () => {
        setConnected(false);
        setStatus('Disconnected');
      });

    room.connect(livekitUrl, token).catch((err) => {
      setStatus(`Connection failed: ${String(err)}`);
    });

    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
      stopLyricSync();
      room.disconnect();
    };
  }, [livekitUrl, token, scheduleSong, updateParticipants, stopLyricSync]);

  const handleStartSong = async () => {
    const room = roomRef.current;
    if (!room) return;
    const startAt = Date.now() + 3000;
    const payload = new TextEncoder().encode(
      JSON.stringify({ type: 'start-song', startAt })
    );
    await room.localParticipant.publishData(payload, { reliable: true });
    scheduleSong(startAt);
  };

  const handleEndSession = async () => {
    stopLyricSync();

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }

    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== 'inactive'
    ) {
      await new Promise<void>((resolve) => {
        mediaRecorderRef.current!.onstop = () => resolve();
        mediaRecorderRef.current!.stop();
      });
    }

    streamRef.current?.getTracks().forEach((t) => t.stop());
    setRecording(false);
    setSessionEnded(true);
    setStatus('Uploading recording...');

    const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
    const formData = new FormData();
    formData.append('audio', blob, 'recording.webm');

    const serverUrl =
      process.env.NEXT_PUBLIC_SERVER_URL ?? 'http://localhost:3001';

    try {
      const uploadRes = await fetch(
        `${serverUrl}/api/upload/${roomName}/${participantName}`,
        { method: 'POST', body: formData }
      );
      if (!uploadRes.ok) throw new Error('Upload failed');

      // Wait for other participants to finish uploading before triggering merge
      setStatus('Waiting for other participants to upload...');
      await new Promise((resolve) => setTimeout(resolve, 3000));

      setStatus('Merging tracks with FFmpeg...');

      const mergeRes = await fetch(`${serverUrl}/api/merge/${roomName}`, {
        method: 'POST',
      });
      if (!mergeRes.ok) {
        const data = (await mergeRes.json()) as { error?: string };
        throw new Error(data.error ?? 'Merge failed');
      }

      const data = (await mergeRes.json()) as { downloadUrl?: string };
      if (data.downloadUrl) {
        setMergeUrl(`${serverUrl}${data.downloadUrl}`);
        setStatus('Done! Your karaoke mix is ready.');
      }
    } catch (err: unknown) {
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }

    roomRef.current?.disconnect();
  };

  return (
    <div className="min-h-screen p-8 max-w-2xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Room: {roomName}</h1>
          <p className="text-gray-400 text-sm">You: {participantName}</p>
        </div>
        <button
          onClick={() => {
            stopLyricSync();
            roomRef.current?.disconnect();
            onLeave();
          }}
          className="px-4 py-1 rounded border border-gray-600 hover:border-gray-400 text-sm text-gray-400"
        >
          Leave
        </button>
      </div>

      {/* Status */}
      <div className="px-4 py-2 rounded bg-gray-800 text-yellow-300 text-sm">
        {status}
      </div>

      {/* Countdown */}
      {countdown !== null && (
        <div className="text-center py-4">
          <span className="text-7xl font-bold text-green-400">{countdown}</span>
          <p className="text-gray-400 mt-2">Get ready...</p>
        </div>
      )}

      {/* Lyrics panel — shown once song starts */}
      {songStarted && lyrics.length > 0 && (
        <div className="rounded-lg bg-gray-800 overflow-hidden">
          <ul
            className="h-64 overflow-y-auto py-4 px-6 space-y-3 scroll-smooth"
            style={{ scrollbarWidth: 'none' }}
          >
            {lyrics.map((line, i) => {
              const isActive = i === activeLyricIndex;
              const isPast = i < activeLyricIndex;

              if (line.text === '') {
                // Empty line = instrumental gap spacer
                return <li key={i} className="h-4" aria-hidden="true" />;
              }

              return (
                <li
                  key={i}
                  ref={(el) => { lyricEls.current[i] = el; }}
                  className={[
                    'text-center transition-all duration-300 leading-snug select-none',
                    isActive
                      ? 'text-yellow-300 text-2xl font-bold scale-105'
                      : isPast
                      ? 'text-gray-600 text-base'
                      : 'text-gray-400 text-base',
                  ].join(' ')}
                >
                  {line.text}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Participants */}
      <div>
        <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wide mb-2">
          Participants ({participants.length})
        </h2>
        <ul className="space-y-1">
          {participants.map((p) => (
            <li key={p} className="flex items-center gap-2 text-sm">
              <span className="w-2 h-2 rounded-full bg-green-400 inline-block" />
              {p}
              {p === participantName && (
                <span className="text-gray-500">(you)</span>
              )}
            </li>
          ))}
        </ul>
      </div>

      {/* Controls */}
      {connected && !sessionEnded && countdown === null && (
        <div className="flex gap-3">
          {!audioUnlocked && (
            <button
              onClick={unlockAudio}
              className="px-6 py-3 rounded bg-yellow-500 hover:bg-yellow-600 text-black font-semibold"
            >
              Enable Audio
            </button>
          )}
          {audioUnlocked && !songStarted && (
            <button
              onClick={handleStartSong}
              className="px-6 py-3 rounded bg-green-600 hover:bg-green-700 font-semibold"
            >
              Start Song (syncs in 3s)
            </button>
          )}
          {songStarted && (
            <button
              onClick={handleEndSession}
              className="px-6 py-3 rounded bg-red-600 hover:bg-red-700 font-semibold"
            >
              End Session &amp; Merge
            </button>
          )}
        </div>
      )}

      {/* Recording indicator */}
      {recording && (
        <div className="flex items-center gap-2 text-red-400 text-sm">
          <span className="animate-pulse w-2.5 h-2.5 rounded-full bg-red-500 inline-block" />
          Recording vocal track...
        </div>
      )}

      {/* Download */}
      {mergeUrl && (
        <div className="pt-4">
          <a
            href={mergeUrl}
            download
            className="inline-block px-6 py-3 rounded bg-blue-600 hover:bg-blue-700 font-semibold"
          >
            Download Merged Karaoke MP3
          </a>
        </div>
      )}
    </div>
  );
}

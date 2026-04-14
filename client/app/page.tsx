'use client';

import { useState } from 'react';
import KaraokeRoom from '@/components/KaraokeRoom';

interface RoomSession {
  roomName: string;
  participantName: string;
  token: string;
  livekitUrl: string;
}

export default function Home() {
  const [session, setSession] = useState<RoomSession | null>(null);
  const [roomName, setRoomName] = useState('');
  const [participantName, setParticipantName] = useState('');
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setJoining(true);

    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_SERVER_URL}/api/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomName, participantName }),
        }
      );

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? 'Failed to get token');
      }

      const { token, livekitUrl } = await res.json();
      setSession({ roomName, participantName, token, livekitUrl });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setJoining(false);
    }
  };

  if (session) {
    return (
      <KaraokeRoom
        roomName={session.roomName}
        participantName={session.participantName}
        token={session.token}
        livekitUrl={session.livekitUrl}
        onLeave={() => setSession(null)}
      />
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-8">
      <div className="w-full max-w-sm space-y-6">
        <h1 className="text-3xl font-bold text-center">Karaoke</h1>

        <form onSubmit={handleJoin} className="space-y-4">
          <div>
            <label className="block text-sm text-gray-400 mb-1">Room Name</label>
            <input
              type="text"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              placeholder="my-karaoke-room"
              required
              className="w-full px-4 py-2 rounded bg-gray-800 border border-gray-700 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">
              Your Name
            </label>
            <input
              type="text"
              value={participantName}
              onChange={(e) => setParticipantName(e.target.value)}
              placeholder="singer1"
              required
              className="w-full px-4 py-2 rounded bg-gray-800 border border-gray-700 focus:outline-none focus:border-blue-500"
            />
          </div>

          {error && <p className="text-red-400 text-sm">{error}</p>}

          <button
            type="submit"
            disabled={joining}
            className="w-full py-2 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-50 font-semibold"
          >
            {joining ? 'Joining...' : 'Join Room'}
          </button>
        </form>

        <p className="text-xs text-gray-500 text-center">
          Share the room name with your co-singer. Place{' '}
          <code className="text-gray-300">backing.mp3</code> in{' '}
          <code className="text-gray-300">client/public/</code>.
        </p>
      </div>
    </div>
  );
}

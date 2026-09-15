import { Server } from "socket.io";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { parseAllowlist, isOriginAllowed } from "./corsPolicy.js";
import {
  verifyAccessToken,
  resolveTokenUser,
  assertActiveHospital,
} from "../middlewares/auth.js";

let io = null;

/**
 * Establishes who a socket is, from the database — never from token claims.
 *
 * The claims said which hospital and role the token was minted for. A socket
 * trusting them kept joining a hospital's rooms after the account was
 * deactivated, its password reset, its session signed out, or its hospital
 * suspended — every check the HTTP API makes on each request. So the handshake
 * runs the same checks, and the rooms come from the record.
 *
 * An invalid handshake connects roomless rather than being refused: the client
 * reconnects on its own after a token refresh, and a hard refusal turns a
 * routine token expiry into a dead realtime channel. Roomless receives nothing.
 */
export async function authenticateSocket(socket, next) {
  // Token travels in the handshake auth payload, never the query string —
  // query strings land in access logs and proxy logs.
  const token = socket.handshake?.auth?.token;
  if (typeof token !== "string" || !token) return next();
  try {
    const payload = verifyAccessToken(token);
    const user = await resolveTokenUser(payload);
    await assertActiveHospital(user.hospitalId);
    // A temporary credential opens nothing else, so it opens no rooms either.
    if (!user.mustChangePassword) {
      socket.data.userId = String(user._id);
      socket.data.hospitalId = String(user.hospitalId);
      socket.data.role = user.role;
    }
  } catch {
    // Roomless, deliberately — see above.
  }
  next();
}

/**
 * The rooms a socket belongs to. Rooms are the access control: nothing is ever
 * broadcast globally, and there is no client event that joins a room.
 */
export function roomsFor({ userId, hospitalId, role } = {}) {
  if (!userId || !hospitalId) return [];
  const rooms = [`user:${userId}`, `hospital:${hospitalId}`];
  if (role) rooms.push(`hospital:${hospitalId}:role:${role}`);
  return rooms;
}

/**
 * Realtime channel.
 *
 * Events carry ids and nothing clinical. A role room reaches everyone holding
 * the role — including staff a restricted record would refuse — so the client
 * is told only that something changed and refetches through the API, where
 * every access rule applies.
 */
export function initSocket(httpServer) {
  const allowlist = parseAllowlist(env.CORS_ORIGIN);
  io = new Server(httpServer, {
    cors: {
      origin: (origin, cb) => cb(null, isOriginAllowed(origin, { allowlist, isProd: env.isProd })),
      credentials: true,
    },
  });

  io.use(authenticateSocket);

  io.on("connection", (socket) => {
    for (const room of roomsFor(socket.data)) socket.join(room);
  });

  logger.info("Socket.IO ready");
  return io;
}

export function getIo() {
  return io;
}

/** Emit to one user, wherever they are signed in. */
export function emitToUser(userId, event, payload) {
  io?.to(`user:${userId}`).emit(event, payload);
}

/** Emit to everyone in a hospital holding a given role — e.g. every nurse. */
export function emitToRole(hospitalId, role, event, payload) {
  io?.to(`hospital:${hospitalId}:role:${role}`).emit(event, payload);
}

export function emitToHospital(hospitalId, event, payload) {
  io?.to(`hospital:${hospitalId}`).emit(event, payload);
}

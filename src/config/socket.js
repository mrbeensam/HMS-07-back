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
 * Resolves who a socket is from the database, never from token claims. An invalid
 * handshake connects roomless rather than being refused, so an expiry is routine.
 */
export async function authenticateSocket(socket, next) {
  // token travels in the handshake auth payload, never the query string: query
  // strings land in access and proxy logs
  const token = socket.handshake?.auth?.token;
  if (typeof token !== "string" || !token) return next();
  try {
    const payload = verifyAccessToken(token);
    const user = await resolveTokenUser(payload);
    await assertActiveHospital(user.hospitalId);
    // a temporary credential opens no rooms
    if (!user.mustChangePassword) {
      socket.data.userId = String(user._id);
      socket.data.hospitalId = String(user.hospitalId);
      socket.data.role = user.role;
    }
  } catch {
    // roomless, deliberately
  }
  next();
}

/** Rooms are the access control: nothing is broadcast globally and no client event joins one. */
export function roomsFor({ userId, hospitalId, role } = {}) {
  if (!userId || !hospitalId) return [];
  const rooms = [`user:${userId}`, `hospital:${hospitalId}`];
  if (role) rooms.push(`hospital:${hospitalId}:role:${role}`);
  return rooms;
}

/**
 * Realtime channel. Events carry ids and nothing clinical: a role room reaches
 * staff a restricted record would refuse, so clients refetch through the API.
 */
export function initSocket(httpServer) {
  const allowlist = parseAllowlist(env.CORS_ORIGIN);
  io = new Server(httpServer, {
    cors: {
      origin: (origin, cb) =>
        cb(null, isOriginAllowed(origin, { allowlist, isProd: env.isProd })),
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

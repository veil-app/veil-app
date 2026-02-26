const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// ============ 매칭 시스템 ============
// 대기 중인 사용자 큐
let waitingQueue = [];

// 현재 연결된 방들
// { roomId: { user1: socketId, user2: socketId } }
const rooms = {};

// 각 소켓이 어느 방에 있는지
const socketRoom = {};

io.on('connection', (socket) => {
  console.log(`✅ 접속: ${socket.id}`);

  // ---- 매칭 요청 ----
  socket.on('find_match', (userData) => {
    console.log(`🔍 매칭 요청: ${socket.id}`, userData);

    // 이미 대기 중이면 무시
    if (waitingQueue.find(u => u.id === socket.id)) return;

    // 대기열에 사용자 추가
    waitingQueue.push({ id: socket.id, userData });

    socket.emit('matching_status', { status: 'waiting', count: waitingQueue.length });

    // 대기자가 2명 이상이면 매칭
    tryMatch();
  });

  // ---- 매칭 취소 ----
  socket.on('cancel_match', () => {
    waitingQueue = waitingQueue.filter(u => u.id !== socket.id);
    socket.emit('matching_status', { status: 'cancelled' });
    console.log(`❌ 매칭 취소: ${socket.id}`);
  });

  // ---- 채팅 메시지 ----
  socket.on('send_message', (data) => {
    const roomId = socketRoom[socket.id];
    if (!roomId) return;

    // 같은 방의 상대방에게 전송
    socket.to(roomId).emit('receive_message', {
      text: data.text,
      timestamp: new Date().toISOString()
    });
  });

  // ---- 상대방 건너뛰기 ----
  socket.on('skip_user', () => {
    leaveCurrentRoom(socket);
    // 다시 대기열에 추가
    socket.emit('matching_status', { status: 'skipped' });
  });

  // ---- 연결 끊김 ----
  socket.on('disconnect', () => {
    console.log(`🔌 연결 끊김: ${socket.id}`);
    waitingQueue = waitingQueue.filter(u => u.id !== socket.id);
    leaveCurrentRoom(socket);
  });

  // ---- WebRTC 시그널링 (음성 채팅용) ----
  socket.on('webrtc_offer', (data) => {
    const roomId = socketRoom[socket.id];
    if (roomId) socket.to(roomId).emit('webrtc_offer', data);
  });

  socket.on('webrtc_answer', (data) => {
    const roomId = socketRoom[socket.id];
    if (roomId) socket.to(roomId).emit('webrtc_answer', data);
  });

  socket.on('webrtc_ice', (data) => {
    const roomId = socketRoom[socket.id];
    if (roomId) socket.to(roomId).emit('webrtc_ice', data);
  });
});

// ============ 매칭 로직 ============
function tryMatch() {
  while (waitingQueue.length >= 2) {
    const user1 = waitingQueue.shift();
    const user2 = waitingQueue.shift();

    const roomId = `room_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    // 방 생성
    rooms[roomId] = { user1: user1.id, user2: user2.id };
    socketRoom[user1.id] = roomId;
    socketRoom[user2.id] = roomId;

    // 두 소켓을 같은 방에 넣기
    const socket1 = io.sockets.sockets.get(user1.id);
    const socket2 = io.sockets.sockets.get(user2.id);

    if (socket1 && socket2) {
      socket1.join(roomId);
      socket2.join(roomId);

      // 매칭 성공 알림
      socket1.emit('match_found', {
        roomId,
        partnerData: user2.userData,
        isInitiator: true  // WebRTC offer 보내는 쪽
      });
      socket2.emit('match_found', {
        roomId,
        partnerData: user1.userData,
        isInitiator: false
      });

      console.log(`🎉 매칭 성공! Room: ${roomId} | ${user1.id} ↔ ${user2.id}`);
    }
  }
}

// ============ 방 나가기 ============
function leaveCurrentRoom(socket) {
  const roomId = socketRoom[socket.id];
  if (!roomId) return;

  // 상대방에게 연결 끊김 알림
  socket.to(roomId).emit('partner_left');

  // 방 정리
  delete rooms[roomId];
  const room = io.sockets.adapter.rooms.get(roomId);
  if (room) {
    room.forEach(sid => {
      delete socketRoom[sid];
    });
  }
  delete socketRoom[socket.id];

  socket.leave(roomId);
  console.log(`🚪 방 나감: ${roomId}`);
}

// ============ 서버 상태 API ============
app.get('/status', (req, res) => {
  res.json({
    online: io.sockets.sockets.size,
    waiting: waitingQueue.length,
    rooms: Object.keys(rooms).length
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 VEIL 서버 실행 중: http://localhost:${PORT}`);
});

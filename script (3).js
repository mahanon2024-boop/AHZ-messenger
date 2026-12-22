import { initializeApp } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updateProfile
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";
import {
  getFirestore, collection, doc, setDoc, getDoc, onSnapshot, query, where,
  orderBy, limitToLast, serverTimestamp, writeBatch, updateDoc, increment, deleteDoc, deleteField
} from "https://www.gstatic.com/firebasejs/12.7.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyD6i4Y4VMtfaNPC2I7A7rMZ4sfzzvFjvRw",
  authDomain: "ahz-messenger.firebaseapp.com",
  projectId: "ahz-messenger",
  storageBucket: "ahz-messenger.firebasestorage.app",
  messagingSenderId: "928296226272",
  appId: "1:928296226272:web:4253926b837be04624af85",
  measurementId: "G-36LW2E10ZY"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = (id) => document.getElementById(id);

let signupMode = false;
let pendingName = "";
let me = null;          // current user
let myName = "";
let activeChat = null;  // { id, otherId, name }
let chats = [];
let stopChats = null;
let stopMessages = null;
let stopPresence = null;
let messageDocs = [];
let lastSeen = 0;
let typingSent = 0;
let replyTo = null;
let editing = null;
let unreadTotals = null;
const welcomeHTML = $("messages").innerHTML;

const initial = (name) => (name || "?").trim().charAt(0).toUpperCase();

function status(id, text) {
  $(id).textContent = text;
}

function errorText(error) {
  const map = {
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/email-already-in-use": "An account with this email already exists.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/invalid-email": "Invalid email address.",
    "auth/operation-not-allowed": "Enable Email/Password in Firebase Console.",
    "permission-denied": "Permission denied. Check your Firestore Rules."
  };
  return map[error.code] || error.message;
}

/* ---------- Login / Sign up ---------- */
function setMode(signup) {
  signupMode = signup;
  $("signupTab").classList.toggle("active", signup);
  $("loginTab").classList.toggle("active", !signup);
  $("nameGroup").classList.toggle("hidden", !signup);
  $("authButton").textContent = signup ? "Create Account" : "Login";
  $("password").autocomplete = signup ? "new-password" : "current-password";
  status("authMessage", "");
}
$("loginTab").onclick = () => setMode(false);
$("signupTab").onclick = () => setMode(true);

$("authForm").onsubmit = async (event) => {
  event.preventDefault();
  const email = $("email").value.trim();
  const password = $("password").value;
  const name = $("displayName").value.trim();
  if (signupMode && !name) return status("authMessage", "Enter your name.");

  $("authButton").disabled = true;
  status("authMessage", "Please wait...");
  try {
    if (signupMode) {
      pendingName = name;
      const { user } = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(user, { displayName: name });
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    $("authForm").reset();
    status("authMessage", "");
  } catch (error) {
    pendingName = "";
    status("authMessage", errorText(error));
  } finally {
    $("authButton").disabled = false;
  }
};

$("logoutButton").onclick = () => signOut(auth);

onAuthStateChanged(auth, async (user) => {
  stopChats?.();
  resetChat();
  chats = [];
  unreadTotals = null;
  renderChats();
  me = user;
  $("authContainer").classList.toggle("hidden", !!user);
  $("messengerApp").classList.toggle("hidden", !user);
  if (!user) return;

  showName(pendingName || user.displayName || user.email.split("@")[0]);
  pendingName = "";
  $("myUid").textContent = user.uid;
  try {
    await setDoc(doc(db, "users", user.uid), { name: myName }, { merge: true });
    listenChats();
  } catch (error) {
    status("chatStatus", errorText(error));
  }
});

/* ---------- Profile ---------- */
function showName(name) {
  myName = name;
  $("userName").textContent = name;
  $("userAvatar").textContent = initial(name);
  $("profileNameInput").value = name;
}

$("saveProfileButton").onclick = async () => {
  const name = $("profileNameInput").value.trim();
  if (!name) return status("profileStatus", "Enter a name.");
  try {
    await updateProfile(me, { displayName: name });
    await setDoc(doc(db, "users", me.uid), { name }, { merge: true });
    await Promise.all(chats.map((chat) =>
      updateDoc(doc(db, "chats", chat.id), { [`names.${me.uid}`]: name })));
    showName(name);
    status("profileStatus", "Profile saved.");
  } catch (error) {
    status("profileStatus", errorText(error));
  }
};

$("copyUidButton").onclick = async () => {
  try {
    await navigator.clipboard.writeText(me.uid);
    status("chatStatus", "UID copied.");
  } catch {
    status("chatStatus", "Copy failed. Select the UID and copy it manually.");
  }
};

/* ---------- Conversations ---------- */
$("startChatButton").onclick = async () => {
  const otherId = $("recipientUid").value.trim();
  if (!otherId) return status("chatStatus", "Enter a UID.");
  if (otherId === me.uid) return status("chatStatus", "You cannot chat with yourself.");
  if (otherId.includes("/")) return status("chatStatus", "Invalid UID.");
  try {
    const other = await getDoc(doc(db, "users", otherId));
    if (!other.exists()) return status("chatStatus", "No user found with this UID.");

    const members = [me.uid, otherId].sort();
    const id = members.join("_");
    const ref = doc(db, "chats", id);
    if (!(await getDoc(ref)).exists()) {
      await setDoc(ref, {
        members,
        names: { [me.uid]: myName, [otherId]: other.data().name },
        unread: { [me.uid]: 0, [otherId]: 0 },
        lastMessage: "",
        updatedAt: serverTimestamp()
      });
    }
    $("recipientUid").value = "";
    status("chatStatus", "");
    openChat(id, otherId, other.data().name);
  } catch (error) {
    status("chatStatus", errorText(error));
  }
};

function listenChats() {
  const mine = query(collection(db, "chats"), where("members", "array-contains", me.uid));
  stopChats = onSnapshot(mine, (snapshot) => {
    const before = unreadTotals;
    chats = snapshot.docs
      .map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))
      .sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));
    notify(before);
    renderChats();
    markRead();
    renderMessages();
    showPresence();
  }, (error) => status("chatStatus", errorText(error)));
}

function renderChats() {
  const list = $("chatList");
  list.replaceChildren();
  if (!chats.length) {
    list.innerHTML = '<p class="empty-note">No conversations yet.</p>';
    return;
  }
  for (const chat of chats) {
    const otherId = chat.members.find((id) => id !== me.uid);
    const name = chat.names?.[otherId] || "User";
    const unread = chat.unread?.[me.uid] || 0;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-item" + (activeChat?.id === chat.id ? " active" : "");
    const title = document.createElement("strong");
    title.textContent = unread ? `${name} (${unread})` : name;
    const preview = document.createElement("span");
    preview.textContent = chat.lastMessage || "New chat";
    button.append(title, preview);
    button.onclick = () => openChat(chat.id, otherId, name);
    list.append(button);
  }
}

function markRead() {
  if (!activeChat || document.hidden) return;
  const chat = chats.find((c) => c.id === activeChat.id);
  if (chat?.unread?.[me.uid]) {
    updateDoc(doc(db, "chats", chat.id), { [`unread.${me.uid}`]: 0, [`readAt.${me.uid}`]: serverTimestamp() }).catch(console.error);
  }
}
document.addEventListener("visibilitychange", markRead);

/* ---------- Messages ---------- */
function resetChat() {
  stopMessages?.();
  stopPresence?.();
  clearAction();
  messageDocs = [];
  lastSeen = 0;
  document.body.classList.remove("in-chat");
  activeChat = null;
  $("messages").innerHTML = welcomeHTML;
  $("chatTitle").textContent = "Welcome to AHZ Messenger";
  $("chatSubtitle").textContent = "Select a conversation to start chatting.";
  $("chatAvatar").textContent = "AHZ";
  $("messageInput").value = "";
  $("messageInput").disabled = $("sendButton").disabled = true;
}

function openChat(id, otherId, name) {
  resetChat();
  activeChat = { id, otherId };
  $("chatTitle").textContent = name;
  document.body.classList.add("in-chat");
  stopPresence = onSnapshot(doc(db, "users", otherId), (snap) => {
    lastSeen = snap.data()?.lastActive?.toMillis() || 0;
    showPresence();
  });
  $("chatAvatar").textContent = initial(name);
  $("messageInput").disabled = $("sendButton").disabled = false;
  $("messages").replaceChildren();
  renderChats();
  markRead();

  const latest = query(collection(db, "chats", id, "messages"),
    orderBy("createdAt"), limitToLast(100));
  stopMessages = onSnapshot(latest, (snapshot) => {
    messageDocs = snapshot.docs;
    renderMessages();
    $("messages").scrollTop = $("messages").scrollHeight;
  }, (error) => status("chatStatus", errorText(error)));
  $("messageInput").focus();
}

$("messageForm").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("messageInput").value.trim();
  if (!text || !activeChat) return;
  const { id, otherId } = activeChat;
  $("messageInput").value = "";

  if (editing) {
    const target = editing;
    const isLast = messageDocs.at(-1)?.id === target.id;
    clearAction();
    try {
      await updateDoc(target.ref, { text, edited: true });
      if (isLast) await updateDoc(doc(db, "chats", id), { lastMessage: text.slice(0, 100) });
    } catch (error) {
      status("chatStatus", errorText(error));
    }
    return;
  }
  const quote = replyTo;
  clearAction();

  const batch = writeBatch(db);
  batch.set(doc(collection(db, "chats", id, "messages")), {
    text, senderId: me.uid, createdAt: serverTimestamp(), ...(quote && { replyTo: quote })
  });
  typingSent = 0;
  batch.update(doc(db, "chats", id), {
    lastMessage: text.slice(0, 100),
    [`typing.${me.uid}`]: 0,
    updatedAt: serverTimestamp(),
    [`unread.${otherId}`]: increment(1)
  });
  try {
    await batch.commit();
  } catch (error) {
    $("messageInput").value = text;
    status("chatStatus", errorText(error));
  }
};

/* ---------- Extras ---------- */
function renderMessages() {
  if (!activeChat) return;
  const chat = chats.find((c) => c.id === activeChat.id);
  const readAt = chat?.readAt?.[activeChat.otherId]?.toMillis() || 0;
  let lastDay = "";
  const nodes = [];
  for (const d of messageDocs) {
    const data = d.data({ serverTimestamps: "estimate" });
    const date = data.createdAt?.toDate() || new Date();
    const mine = data.senderId === me.uid;
    const day = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    if (day !== lastDay) {
      const label = document.createElement("div");
      label.className = "day";
      label.textContent = lastDay = day;
      nodes.push(label);
    }
    const item = document.createElement("div");
    item.className = "message " + (mine ? "sent" : "received");
    if (data.image?.startsWith("data:image/jpeg;base64,")) {
      const photo = document.createElement("img");
      photo.src = data.image;
      photo.alt = "Photo";
      photo.className = "photo";
      item.append(photo);
    } else if (data.audio?.startsWith("data:audio/")) {
      const player = document.createElement("audio");
      player.controls = true;
      player.src = data.audio;
      player.onclick = (event) => event.stopPropagation();
      item.append(player, "Voice");
    } else {
      item.textContent = data.text;
    }
    const meta = document.createElement("small");
    meta.textContent = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (mine) {
      const seen = date.getTime() <= readAt;
      meta.textContent += d.metadata.hasPendingWrites ? " 🕓" : seen ? " ✓✓ Seen" : " ✓";
    }
    if (data.edited) meta.textContent = "edited · " + meta.textContent;
    if (data.replyTo) {
      const quoted = document.createElement("blockquote");
      quoted.textContent = data.replyTo;
      item.prepend(quoted);
    }
    item.append(meta);
    const reactions = Object.values(data.reactions || {});
    if (reactions.length) {
      const row = document.createElement("div");
      row.textContent = reactions.join(" ");
      item.append(row);
    }
    item.onclick = () => showMenu(d);
    nodes.push(item);
  }
  $("messages").replaceChildren(...nodes);
}

async function removeMessage(d) {
  if (!confirm("Delete this message for everyone?")) return;
  const chatRef = doc(db, "chats", activeChat.id);
  const isLast = messageDocs.at(-1)?.id === d.id;
  try {
    await deleteDoc(d.ref);
    if (isLast) await updateDoc(chatRef, { lastMessage: "Message deleted" });
  } catch (error) {
    status("chatStatus", errorText(error));
  }
}

function showPresence() {
  if (!activeChat) return;
  const chat = chats.find((c) => c.id === activeChat.id);
  const typing = Date.now() - (chat?.typing?.[activeChat.otherId] || 0) < 4000;
  $("chatSubtitle").textContent = typing ? "typing..."
    : Date.now() - lastSeen < 70000 ? "Online"
    : lastSeen ? "Last seen " + new Date(lastSeen).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "Offline";
}
setInterval(showPresence, 2000);

function heartbeat() {
  if (me && !document.hidden) {
    setDoc(doc(db, "users", me.uid), { lastActive: serverTimestamp() }, { merge: true }).catch(console.error);
  }
}
setInterval(heartbeat, 30000);
onAuthStateChanged(auth, heartbeat);
document.addEventListener("visibilitychange", heartbeat);

$("messageInput").addEventListener("input", () => {
  if (!activeChat || Date.now() - typingSent < 2500) return;
  typingSent = Date.now();
  updateDoc(doc(db, "chats", activeChat.id), { [`typing.${me.uid}`]: typingSent }).catch(console.error);
});

function makeButton(text, label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-btn";
  button.textContent = text;
  button.ariaLabel = button.title = label;
  button.onclick = onClick;
  return button;
}

const header = document.querySelector(".chat-header");
header.prepend(makeButton("←", "Back", () => { resetChat(); renderChats(); }));
header.firstChild.classList.add("back-btn");

if (localStorage.getItem("theme") === "dark") document.body.classList.add("dark");
header.append(makeButton("🌓", "Dark mode", () => {
  localStorage.setItem("theme", document.body.classList.toggle("dark") ? "dark" : "light");
}));
document.querySelector(".sidebar-header").append(makeButton("🌓", "Dark mode", () => header.lastChild.click()));

const search = document.createElement("input");
search.type = "search";
search.placeholder = "Search chats";
search.oninput = filterChats;
$("chatList").before(search);
function filterChats() {
  const term = search.value.toLowerCase();
  for (const item of $("chatList").querySelectorAll(".chat-item")) {
    item.hidden = !item.textContent.toLowerCase().includes(term);
  }
}
new MutationObserver(filterChats).observe($("chatList"), { childList: true });

const emojis = document.createElement("div");
emojis.className = "emojis hidden";
for (const emoji of ["😀","😂","😍","😊","😢","😡","👍","🙏","❤️","🔥","🎉","👋"]) {
  emojis.append(makeButton(emoji, emoji, () => {
    if ($("messageInput").disabled) return;
    $("messageInput").value += emoji;
    $("messageInput").focus();
  }));
}
$("messageForm").before(emojis);
$("messageForm").prepend(makeButton("😊", "Emoji", () => emojis.classList.toggle("hidden")));

/* ---------- Message actions ---------- */
const actions = document.createElement("div");
actions.className = "emojis hidden";
$("messageForm").before(actions);

function clearAction() {
  if (editing) $("messageInput").value = "";
  replyTo = editing = null;
  document.querySelector(".action-bar")?.classList.add("hidden");
}

function showMenu(d) {
  const data = d.data();
  const bar = document.querySelector(".action-bar");
  const close = () => bar.classList.add("hidden");
  const add = (text, run) => bar.append(makeButton(text, text, () => { close(); run(); }));
  clearAction();
  bar.replaceChildren();
  for (const emoji of ["👍", "❤️", "😂", "😮", "😢"]) {
    add(emoji, () => {
      const current = data.reactions?.[me.uid];
      updateDoc(d.ref, { [`reactions.${me.uid}`]: current === emoji ? deleteField() : emoji })
        .catch((error) => status("chatStatus", errorText(error)));
    });
  }
  add("Reply", () => {
    replyTo = data.text.slice(0, 120);
    showNote("Replying to: " + replyTo);
  });
  add("Copy", () => navigator.clipboard.writeText(data.text).catch(console.error));
  add("Forward", () => forwardMessage(data));
  if (data.senderId === me.uid) {
    add("Edit", () => {
      editing = d;
      $("messageInput").value = data.text;
      showNote("Editing message");
    });
    add("Delete", () => removeMessage(d));
  }
  add("✕", clearAction);
  bar.classList.remove("hidden");
}

function showNote(text) {
  const bar = document.querySelector(".action-bar");
  const note = document.createElement("span");
  note.textContent = text.slice(0, 60);
  bar.replaceChildren(note, makeButton("✕", "Cancel", clearAction));
  bar.classList.remove("hidden");
  $("messageInput").focus();
}
actions.classList.add("action-bar");

function notify(before) {
  unreadTotals = Object.fromEntries(chats.map((c) => [c.id, c.unread?.[me.uid] || 0]));
  const total = Object.values(unreadTotals).reduce((a, b) => a + b, 0);
  document.title = total ? `(${total}) AHZ Messenger` : "AHZ Messenger";
  if (!before || !document.hidden || window.Notification?.permission !== "granted") return;
  for (const chat of chats) {
    if (unreadTotals[chat.id] > (before[chat.id] || 0)) {
      try {
        new Notification("New message", { body: chat.lastMessage });
      } catch (error) {
        console.error(error);
      }
    }
  }
}

document.querySelector(".sidebar-header").append(
  makeButton("🔔", "Enable notifications", async () => {
    if (!window.Notification) return status("chatStatus", "Notifications are not supported here.");
    const result = await Notification.requestPermission();
    status("chatStatus", result === "granted" ? "Notifications enabled." : "Notifications are blocked.");
  }));

/* ---------- Audio / video calls (WebRTC) ---------- */
const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };
let call = null;      // { ref, pc, stream, stop, timer }
let stopIncoming = null;

const overlay = document.createElement("div");
overlay.className = "call-screen hidden";
overlay.innerHTML = `<p></p><video class="remote" autoplay playsinline></video>
<video class="local" autoplay playsinline muted></video><div></div>`;
document.body.append(overlay);
const [callText, remoteVideo, localVideo, callButtons] = overlay.children;

function callButton(text, run, extra = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "call-btn " + extra;
  button.textContent = text;
  button.onclick = run;
  return button;
}

function showCall(text, ...buttons) {
  callText.textContent = text;
  callButtons.replaceChildren(...buttons);
  overlay.classList.remove("hidden");
}

function endCall(notifyOther = true) {
  if (!call) return;
  const old = call;
  call = null;
  clearTimeout(old.timer);
  old.stop?.();
  old.stream?.getTracks().forEach((track) => track.stop());
  old.pc?.close();
  remoteVideo.srcObject = localVideo.srcObject = null;
  overlay.classList.add("hidden");
  if (notifyOther && old.ref) updateDoc(old.ref, { status: "ended" }).catch(console.error);
}

async function prepare(current, video) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
  if (call !== current) {
    stream.getTracks().forEach((track) => track.stop());
    return false;
  }
  current.stream = localVideo.srcObject = stream;
  const pc = current.pc = new RTCPeerConnection(rtcConfig);
  stream.getTracks().forEach((track) => pc.addTrack(track, stream));
  pc.ontrack = (event) => { remoteVideo.srcObject = event.streams[0]; };
  pc.onconnectionstatechange = () => {
    if (call !== current) return;
    if (pc.connectionState === "connected") {
      clearTimeout(current.timer);
      callText.textContent = "Connected";
    }
    if (pc.connectionState === "failed") {
      endCall();
      alert("Call failed. Your network may be blocking the connection.");
    }
  };
  return true;
}

// wait until network candidates are added to the description
function gathered(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && resolve());
    setTimeout(resolve, 3000);
  });
}

function inCallButtons() {
  const mute = callButton("Mute", () => {
    const track = call?.stream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    mute.textContent = track.enabled ? "Mute" : "Unmute";
  });
  return [mute, callButton("End call", () => endCall(), "red")];
}

function watch(current) {
  current.stop = onSnapshot(current.ref, async (snap) => {
    const data = snap.data();
    if (call !== current || !data) return;
    if (data.status === "ended") return endCall(false);
    if (data.answer && data.from === me.uid && !current.pc.currentRemoteDescription) {
      callText.textContent = "Connecting...";
      await current.pc.setRemoteDescription(data.answer);
    }
  }, console.error);
}

async function startCall(video) {
  if (!activeChat) return alert("Open a chat first.");
  if (call) return;
  const { id, otherId } = activeChat;
  const current = call = {};
  showCall("Calling " + $("chatTitle").textContent + "...", ...inCallButtons());
  try {
    if (!(await prepare(current, video))) return;
    await current.pc.setLocalDescription(await current.pc.createOffer());
    await gathered(current.pc);
    if (call !== current) return;
    const ref = doc(collection(db, "calls"));
    await setDoc(ref, {
      chatId: id, from: me.uid, to: otherId, fromName: myName, video,
      offer: current.pc.localDescription.toJSON(), status: "ringing", createdAt: serverTimestamp()
    });
    if (call !== current) return updateDoc(ref, { status: "ended" });
    current.ref = ref;
    watch(current);
    current.timer = setTimeout(() => { endCall(); alert("No answer."); }, 45000);
  } catch (error) {
    endCall();
    alert("Could not start the call: " + error.message);
  }
}

function incoming(ref, data) {
  if (call) {
    if (call.ref?.id !== ref.id) updateDoc(ref, { status: "ended" }).catch(console.error);
    return;
  }
  const current = call = { ref };
  const accept = callButton("Accept", async () => {
    showCall("Connecting...", ...inCallButtons());
    try {
      if (!(await prepare(current, data.video))) return;
      await current.pc.setRemoteDescription(data.offer);
      await current.pc.setLocalDescription(await current.pc.createAnswer());
      await gathered(current.pc);
      if (call !== current) return;
      await updateDoc(ref, { answer: current.pc.localDescription.toJSON(), status: "accepted" });
    } catch (error) {
      endCall();
      alert("Could not answer the call: " + error.message);
    }
  }, "green");
  showCall(`${data.fromName} - incoming ${data.video ? "video" : "audio"} call`,
    accept, callButton("Decline", () => endCall(), "red"));
  watch(current);
  navigator.vibrate?.([500, 300, 500]);
}

onAuthStateChanged(auth, (user) => {
  stopIncoming?.();
  endCall(false);
  if (!user) return;
  const ringing = query(collection(db, "calls"),
    where("to", "==", user.uid), where("status", "==", "ringing"));
  stopIncoming = onSnapshot(ringing, (snapshot) => {
    for (const d of snapshot.docs) {
      const created = d.data({ serverTimestamps: "estimate" }).createdAt?.toMillis() || 0;
      if (Date.now() - created < 60000) incoming(d.ref, d.data());
    }
  }, console.error);
});

$("logoutButton").onclick = () => { endCall(); signOut(auth); };
window.addEventListener("pagehide", () => endCall());

// keep the theme button last in the header
header.lastChild.before(
  makeButton("📞", "Audio call", () => startCall(false)),
  makeButton("📹", "Video call", () => startCall(true)));

/* ---------- Photo sharing (small compressed images stored in Firestore) ---------- */
const photoInput = document.createElement("input");
photoInput.type = "file";
photoInput.accept = "image/*";
photoInput.hidden = true;
document.body.append(photoInput);
$("messageForm").prepend(makeButton("📷", "Send photo", () => {
  if (!activeChat) return alert("Open a chat first.");
  photoInput.click();
}));

async function compress(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 800 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.6);
}

photoInput.onchange = async () => {
  const file = photoInput.files[0];
  photoInput.value = "";
  if (!file || !activeChat) return;
  const { id, otherId } = activeChat;
  try {
    const image = await compress(file);
    if (image.length > 250000) return alert("This photo is too large.");
    const batch = writeBatch(db);
    batch.set(doc(collection(db, "chats", id, "messages")), {
      text: "📷 Photo", image, senderId: me.uid, createdAt: serverTimestamp()
    });
    batch.update(doc(db, "chats", id), {
      lastMessage: "📷 Photo", updatedAt: serverTimestamp(), [`unread.${otherId}`]: increment(1)
    });
    await batch.commit();
  } catch (error) {
    alert("Could not send the photo: " + error.message);
  }
};

/* ---------- Forgot password ---------- */
import { sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js";

const forgot = makeButton("Forgot password?", "Forgot password", async () => {
  const email = $("email").value.trim();
  if (!email) return status("authMessage", "Enter your email first.");
  try {
    await sendPasswordResetEmail(auth, email);
    status("authMessage", "If this account exists, a reset link has been sent. Check Spam too.");
  } catch (error) {
    status("authMessage", errorText(error));
  }
});
forgot.style.fontSize = "14px";
$("authButton").after(forgot);

/* ---------- Voice messages (up to 30 seconds) ---------- */
let recorder = null;
const mic = makeButton("🎤", "Voice message", async () => {
  if (recorder) return recorder.state === "recording" && recorder.stop();
  if (!activeChat) return alert("Open a chat first.");
  const { id, otherId } = activeChat;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const current = recorder = new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
    const timer = setTimeout(() => current.state === "recording" && current.stop(), 30000);
    current.ondataavailable = (event) => chunks.push(event.data);
    current.onstop = () => {
      clearTimeout(timer);
      stream.getTracks().forEach((track) => track.stop());
      recorder = null;
      mic.textContent = "🎤";
      if (!confirm("Send this voice message?")) return;
      const reader = new FileReader();
      reader.onload = async () => {
        if (reader.result.length > 250000) return alert("Recording is too large.");
        try {
          await sendExtra(id, otherId, "🎤 Voice message", { audio: reader.result });
        } catch (error) {
          alert("Could not send: " + error.message);
        }
      };
      reader.readAsDataURL(new Blob(chunks, { type: current.mimeType }));
    };
    current.start();
    mic.textContent = "⏹️";
  } catch (error) {
    recorder = null;
    alert("Microphone error: " + error.message);
  }
});
$("messageForm").prepend(mic);

function sendExtra(chatId, otherId, text, extra) {
  const batch = writeBatch(db);
  batch.set(doc(collection(db, "chats", chatId, "messages")), {
    text, ...extra, senderId: me.uid, createdAt: serverTimestamp()
  });
  batch.update(doc(db, "chats", chatId), {
    lastMessage: text.slice(0, 100), updatedAt: serverTimestamp(), [`unread.${otherId}`]: increment(1)
  });
  return batch.commit();
}

/* ---------- Forward ---------- */
function forwardMessage(data) {
  const bar = document.querySelector(".action-bar");
  const extra = { ...(data.image && { image: data.image }), ...(data.audio && { audio: data.audio }) };
  bar.replaceChildren(...chats.map((chat) => {
    const otherId = chat.members.find((id) => id !== me.uid);
    const name = chat.names?.[otherId] || "User";
    return makeButton("➡️ " + name, "Forward to " + name, async () => {
      clearAction();
      try {
        await sendExtra(chat.id, otherId, data.text, extra);
      } catch (error) {
        alert("Could not forward: " + error.message);
      }
    });
  }), makeButton("✕", "Cancel", clearAction));
  bar.classList.remove("hidden");
}

/* ---------- Search inside a chat ---------- */
const finder = document.createElement("input");
finder.type = "search";
finder.placeholder = "Search messages";
finder.className = "finder hidden";
header.after(finder);
function filterMessages() {
  const term = finder.classList.contains("hidden") ? "" : finder.value.toLowerCase();
  for (const item of $("messages").querySelectorAll(".message")) {
    item.hidden = !item.textContent.toLowerCase().includes(term);
  }
}
finder.oninput = filterMessages;
new MutationObserver(filterMessages).observe($("messages"), { childList: true });

/* ---------- Wallpaper ---------- */
const papers = ["", "#dcecff", "#e3f4e1", "#ffe8ef", "#fff1d6"];
let paper = Number(localStorage.getItem("paper")) || 0;
function applyPaper() {
  $("messages").style.background = papers[paper] || "";
  $("messages").style.color = papers[paper] ? "#111" : "";
  $("messages").style.setProperty("--text", papers[paper] ? "#111" : "");
  $("messages").style.setProperty("--panel", papers[paper] ? "#fff" : "");
  $("messages").style.setProperty("--mine", papers[paper] ? "#e4deff" : "");
  $("messages").style.setProperty("--muted", papers[paper] ? "#555" : "");
}
applyPaper();
header.lastChild.before(
  makeButton("🔍", "Search messages", () => {
    finder.classList.toggle("hidden");
    finder.value = "";
    filterMessages();
  }),
  makeButton("🎨", "Wallpaper", () => {
    paper = (paper + 1) % papers.length;
    localStorage.setItem("paper", paper);
    applyPaper();
  }));

/* ---------- Ringtone ---------- */
let audioContext = null;
document.addEventListener("click", () => {
  audioContext ||= new AudioContext();
  audioContext.resume();
});
setInterval(() => {
  const ringing = !overlay.classList.contains("hidden") && callButtons.querySelector(".green");
  if (!ringing || audioContext?.state !== "running") return;
  const tone = audioContext.createOscillator();
  tone.frequency.value = 700;
  tone.connect(audioContext.destination);
  tone.start();
  tone.stop(audioContext.currentTime + 0.6);
}, 1500);

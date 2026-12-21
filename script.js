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
    item.textContent = data.text;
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
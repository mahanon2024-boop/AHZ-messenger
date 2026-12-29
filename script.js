import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updateProfile, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getFirestore, collection, doc, setDoc, getDoc, getDocs, onSnapshot, query, where,
  orderBy, limitToLast, serverTimestamp, writeBatch, updateDoc, increment, deleteDoc, deleteField, addDoc
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyD6i4Y4VMtfaNPC2I7A7rMZ4sfzzvFjvRw",
  authDomain: "ahz-messenger." + "firebaseapp.com",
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

let signupMode = false, pendingName = "", me = null, myName = "", myPhoto = "";
let myBio = "Hey there! I am using AHZ Messenger.";
let starOnly = false;
let activeChat = null, chats = [], stopChats = null, stopMessages = null, stopPresence = null;
let messageDocs = [], lastSeen = 0, otherBio = "", typingSent = 0, replyTo = null, editing = null, unreadTotals = null;
const welcomeHTML = $("messages").innerHTML;

const initial = (name) => (name || "?").trim().charAt(0).toUpperCase();
const status = (id, text) => { $(id).textContent = text; };

function renderAvatar(el, name, photo) {
  if (photo) {
    const img = document.createElement("img");
    img.src = photo;
    img.alt = "Avatar";
    el.replaceChildren(img);
  } else el.textContent = initial(name);
}

function errorText(error) {
  const map = {
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/email-already-in-use": "Account with this email already exists.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/invalid-email": "Invalid email address.",
    "permission-denied": "Permission denied. Check Firestore Rules."
  };
  return map[error.code] || error.message;
}

/* PWA */
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(console.error);
let deferredPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  $("installAppBtn").classList.remove("hidden");
});
$("installAppBtn").onclick = async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  $("installAppBtn").classList.add("hidden");
};

/* Auth */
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

$("authForm").onsubmit = async (e) => {
  e.preventDefault();
  const email = $("email").value.trim().toLowerCase();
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
  } catch (err) {
    pendingName = "";
    status("authMessage", errorText(err));
  } finally {
    $("authButton").disabled = false;
  }
};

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

  const defaultName = pendingName || user.displayName || user.email.split("@")[0];
  pendingName = "";
  $("myUid").textContent = user.uid;
  try {
    const userRef = doc(db, "users", user.uid);
    const snap = await getDoc(userRef);
    const ex = snap.exists() ? snap.data() : {};
    myName = ex.name || defaultName;
    myPhoto = ex.photo || "";
    myBio = ex.bio || "Hey there! I am using AHZ Messenger.";
    showProfile();
    await setDoc(userRef, {
      name: myName, nameLower: myName.toLowerCase(),
      email: user.email.toLowerCase(), bio: myBio, photo: myPhoto
    }, { merge: true });
    listenChats();
  } catch (err) {
    status("chatStatus", errorText(err));
  }
});

/* Profile */
function showProfile() {
  $("userName").textContent = myName;
  $("userBioText").textContent = myBio;
  $("profileNameInput").value = myName;
  $("profileBioInput").value = myBio;
  renderAvatar($("userAvatar"), myName, myPhoto);
}

$("userAvatar").onclick = () => $("avatarInput").click();
$("avatarInput").onchange = async () => {
  const file = $("avatarInput").files[0];
  $("avatarInput").value = "";
  if (!file) return;
  try {
    const photo = await compress(file, 200, 0.7);
    if (photo.length > 80000) return status("profileStatus", "Image too large.");
    myPhoto = photo;
    await setDoc(doc(db, "users", me.uid), { photo }, { merge: true });
    await Promise.all(chats.filter(c => !c.isGroup).map(c =>
      updateDoc(doc(db, "chats", c.id), { [`photos.${me.uid}`]: photo })));
    showProfile();
    status("profileStatus", "Photo updated.");
  } catch (err) {
    status("profileStatus", errorText(err));
  }
};

$("saveProfileButton").onclick = async () => {
  const name = $("profileNameInput").value.trim();
  const bio = $("profileBioInput").value.trim() || "Hey there! I am using AHZ Messenger.";
  if (!name) return status("profileStatus", "Enter a name.");
  try {
    await updateProfile(me, { displayName: name });
    await setDoc(doc(db, "users", me.uid), { name, nameLower: name.toLowerCase(), bio }, { merge: true });
    await Promise.all(chats.filter(c => !c.isGroup).map(c =>
      updateDoc(doc(db, "chats", c.id), { [`names.${me.uid}`]: name })));
    myName = name;
    myBio = bio;
    showProfile();
    status("profileStatus", "Profile saved.");
  } catch (err) {
    status("profileStatus", errorText(err));
  }
};

$("copyUidButton").onclick = async () => {
  try {
    await navigator.clipboard.writeText(me.uid);
    status("chatStatus", "UID copied.");
  } catch {
    status("chatStatus", "Copy failed.");
  }
};

/* Find People */
$("startChatButton").onclick = async () => {
  const qText = $("recipientQuery").value.trim();
  const box = $("searchResults");
  box.replaceChildren();
  if (!qText) return status("chatStatus", "Enter email, name, or UID.");
  status("chatStatus", "Searching...");
  try {
    const found = new Map();
    if (!qText.includes("/") && !qText.includes("@") && qText.length >= 20) {
      const s = await getDoc(doc(db, "users", qText));
      if (s.exists() && s.id !== me.uid) found.set(s.id, s.data());
    }
    if (qText.includes("@")) {
      const s = await getDocs(query(collection(db, "users"), where("email", "==", qText.toLowerCase())));
      s.forEach(d => { if (d.id !== me.uid) found.set(d.id, d.data()); });
    }
    const sName = await getDocs(query(collection(db, "users"),
      where("nameLower", ">=", qText.toLowerCase()),
      where("nameLower", "<=", qText.toLowerCase() + "\uf8ff")));
    sName.forEach(d => { if (d.id !== me.uid) found.set(d.id, d.data()); });

    if (!found.size) return status("chatStatus", "No user found.");
    status("chatStatus", "");
    if (found.size === 1) {
      const [uid, data] = [...found.entries()][0];
      $("recipientQuery").value = "";
      return startDirectChat(uid, data);
    }
    for (const [uid, data] of found.entries()) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-user-btn";
      const strong = document.createElement("strong");
      strong.textContent = data.name;
      const span = document.createElement("span");
      span.textContent = data.email || "";
      btn.append(strong, span);
      btn.onclick = () => { $("recipientQuery").value = ""; box.replaceChildren(); startDirectChat(uid, data); };
      box.append(btn);
    }
  } catch (err) {
    status("chatStatus", errorText(err));
  }
};

async function startDirectChat(otherId, otherData) {
  if (otherId === me.uid) return status("chatStatus", "Cannot chat with yourself.");
  const members = [me.uid, otherId].sort();
  const id = members.join("_");
  const ref = doc(db, "chats", id);
  if (!(await getDoc(ref)).exists()) {
    await setDoc(ref, {
      members, isGroup: false,
      names: { [me.uid]: myName, [otherId]: otherData.name },
      photos: { [me.uid]: myPhoto, [otherId]: otherData.photo || "" },
      unread: { [me.uid]: 0, [otherId]: 0 },
      lastMessage: "", updatedAt: serverTimestamp()
    });
  }
  openChat(id, otherId, otherData.name, false, otherData.photo || "");
}

/* Group Chat */
$("openGroupModalBtn").onclick = () => {
  const list = $("groupMembersList");
  list.replaceChildren();
  const contacts = chats.filter(c => !c.isGroup);
  if (!contacts.length) return alert("Start at least one personal chat first.");
  for (const c of contacts) {
    const otherId = c.members.find(id => id !== me.uid);
    const name = c.names?.[otherId] || "User";
    const lbl = document.createElement("label");
    lbl.className = "member-check";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.value = otherId;
    check.dataset.name = name;
    const label = document.createElement("span");
    label.textContent = name;
    lbl.append(check, " ", label);
    list.append(lbl);
  }
  $("groupModal").classList.remove("hidden");
};
$("cancelGroupBtn").onclick = () => $("groupModal").classList.add("hidden");

$("createGroupBtn").onclick = async () => {
  const groupName = $("groupNameInput").value.trim();
  if (!groupName) return alert("Enter group name.");
  const checked = [...$("groupMembersList").querySelectorAll("input:checked")];
  if (!checked.length) return alert("Select at least 1 friend.");
  const members = [me.uid, ...checked.map(el => el.value)];
  const names = { [me.uid]: myName }, unread = { [me.uid]: 0 };
  for (const el of checked) { names[el.value] = el.dataset.name; unread[el.value] = 0; }
  try {
    const ref = await addDoc(collection(db, "chats"), {
      isGroup: true, groupName, members, names, unread,
      lastMessage: `${myName} created "${groupName}"`, updatedAt: serverTimestamp()
    });
    $("groupNameInput").value = "";
    $("groupModal").classList.add("hidden");
    openChat(ref.id, null, groupName, true, "");
  } catch (err) {
    alert("Group error: " + err.message);
  }
};

/* Chats & Messages */
function listenChats() {
  const mine = query(collection(db, "chats"), where("members", "array-contains", me.uid));
  stopChats = onSnapshot(mine, (snap) => {
    const before = unreadTotals;
    chats = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))
      .sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));
    notify(before);
    renderChats();
    markRead();
    renderMessages();
    showPresence();
    showPin();
  }, err => status("chatStatus", errorText(err)));
}

function renderChats() {
  const list = $("chatList");
  list.replaceChildren();
  if (!chats.length) return (list.innerHTML = '<p class="empty-note">No conversations yet.</p>');
  for (const chat of chats) {
    const isGroup = !!chat.isGroup;
    const otherId = isGroup ? null : chat.members.find(id => id !== me.uid);
    const name = isGroup ? chat.groupName : (chat.names?.[otherId] || "User");
    const photo = isGroup ? "" : (chat.photos?.[otherId] || "");
    const unread = chat.unread?.[me.uid] || 0;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chat-item" + (activeChat?.id === chat.id ? " active" : "");
    const av = document.createElement("div");
    av.className = "avatar";
    renderAvatar(av, isGroup ? "👥" : name, photo);

    const wrap = document.createElement("div");
    wrap.className = "chat-item-text";
    const title = document.createElement("strong");
    title.textContent = unread ? `${name} (${unread})` : name;
    const prev = document.createElement("span");
    prev.textContent = chat.lastMessage || "New chat";
    wrap.append(title, prev);
    btn.append(av, wrap);
    btn.onclick = () => openChat(chat.id, otherId, name, isGroup, photo);
    list.append(btn);
  }
}

function markRead() {
  if (!activeChat || document.hidden) return;
  const chat = chats.find(c => c.id === activeChat.id);
  if (chat?.unread?.[me.uid]) {
    updateDoc(doc(db, "chats", chat.id), {
      [`unread.${me.uid}`]: 0, [`readAt.${me.uid}`]: serverTimestamp()
    }).catch(console.error);
  }
}
document.addEventListener("visibilitychange", markRead);

function resetChat() {
  stopMessages?.();
  stopPresence?.();
  clearAction();
  messageDocs = [];
  lastSeen = 0;
  otherBio = "";
  document.body.classList.remove("in-chat");
  activeChat = null;
  starOnly = false;
  pinBar.style.display = "none";
  $("messages").innerHTML = welcomeHTML;
  $("chatTitle").textContent = "Welcome to AHZ Messenger";
  $("chatSubtitle").textContent = "Select a conversation to start chatting.";
  $("chatAvatar").textContent = "AHZ";
  $("messageInput").value = "";
  $("messageInput").disabled = $("sendButton").disabled = true;
}

function openChat(id, otherId, name, isGroup = false, photo = "") {
  resetChat();
  activeChat = { id, otherId, name, isGroup };
  $("chatTitle").textContent = name;
  document.body.classList.add("in-chat");
  renderAvatar($("chatAvatar"), isGroup ? "👥" : name, photo);

  if (!isGroup && otherId) {
    stopPresence = onSnapshot(doc(db, "users", otherId), (snap) => {
      const u = snap.data();
      lastSeen = u?.lastActive?.toMillis() || 0;
      otherBio = u?.bio || "";
      if (u?.photo) renderAvatar($("chatAvatar"), name, u.photo);
      showPresence();
    });
  } else {
    const chat = chats.find(c => c.id === id);
    $("chatSubtitle").textContent = `${chat?.members?.length || 2} members`;
  }

  $("messageInput").disabled = $("sendButton").disabled = false;
  $("messages").replaceChildren();
  renderChats();
  markRead();
  showPin();

  const latest = query(collection(db, "chats", id, "messages"), orderBy("createdAt"), limitToLast(100));
  stopMessages = onSnapshot(latest, (snap) => {
    messageDocs = snap.docs;
    renderMessages();
    $("messages").scrollTop = $("messages").scrollHeight;
  }, err => status("chatStatus", errorText(err)));
  $("messageInput").focus();
}

function buildUnreadUpdates(chatId) {
  const chat = chats.find(c => c.id === chatId);
  const updates = {};
  if (chat?.members) {
    for (const m of chat.members) if (m !== me.uid) updates[`unread.${m}`] = increment(1);
  } else if (activeChat?.otherId) {
    updates[`unread.${activeChat.otherId}`] = increment(1);
  }
  return updates;
}

$("messageForm").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("messageInput").value.trim();
  if (!text || !activeChat) return;
  const { id } = activeChat;
  $("messageInput").value = "";

  if (editing) {
    const target = editing;
    const isLast = messageDocs.at(-1)?.id === target.id;
    clearAction();
    try {
      await updateDoc(target.ref, { text, edited: true });
      if (isLast) await updateDoc(doc(db, "chats", id), { lastMessage: text.slice(0, 100) });
    } catch (err) {
      status("chatStatus", errorText(err));
    }
    return;
  }
  const quote = replyTo;
  clearAction();
  const batch = writeBatch(db);
  batch.set(doc(collection(db, "chats", id, "messages")), {
    text, senderId: me.uid, senderName: myName, createdAt: serverTimestamp(), ...(quote && { replyTo: quote })
  });
  typingSent = 0;
  batch.update(doc(db, "chats", id), {
    lastMessage: `${activeChat.isGroup ? myName + ": " : ""}${text.slice(0, 90)}`,
    [`typing.${me.uid}`]: 0, updatedAt: serverTimestamp(), ...buildUnreadUpdates(id)
  });
  try {
    await batch.commit();
  } catch (err) {
    $("messageInput").value = text;
    status("chatStatus", errorText(err));
  }
};

function renderMessages() {
  if (!activeChat) return;
  const chat = chats.find(c => c.id === activeChat.id);
  const readAt = activeChat.otherId ? (chat?.readAt?.[activeChat.otherId]?.toMillis() || 0) : 0;
  let lastDay = "";
  const nodes = [];

  for (const d of messageDocs) {
    const data = d.data({ serverTimestamps: "estimate" });
    const date = data.createdAt?.toDate() || new Date();
    const mine = data.senderId === me.uid;
    const day = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    if (day !== lastDay) {
      const lbl = document.createElement("div");
      lbl.className = "day";
      lbl.textContent = lastDay = day;
      nodes.push(lbl);
    }
    const item = document.createElement("div");
    if (starOnly && !isStarred(d.id)) continue;
    item.className = "message " + (mine ? "sent" : "received");
    item.dataset.id = d.id;

    if (activeChat.isGroup && !mine && data.senderName) {
      const tag = document.createElement("span");
      tag.className = "sender-tag";
      tag.textContent = data.senderName;
      item.append(tag);
    }
    if (data.image?.startsWith("data:image/")) {
      const photo = document.createElement("img");
      photo.src = data.image;
      photo.alt = "Photo";
      photo.className = "photo";
      item.append(photo);
    } else if (data.audio?.startsWith("data:audio/")) {
      const player = document.createElement("audio");
      player.controls = true;
      player.src = data.audio;
      player.onclick = (ev) => ev.stopPropagation();
      item.append(player, "Voice");
    } else {
      item.append(document.createTextNode(data.text));
    }

    const meta = document.createElement("small");
    meta.textContent = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (mine && !activeChat.isGroup) {
      const seen = date.getTime() <= readAt;
      meta.textContent += d.metadata.hasPendingWrites ? " 🕓" : seen ? " ✓✓ Seen" : " ✓";
    }
    if (data.edited) meta.textContent = "edited · " + meta.textContent;
    if (data.replyTo) {
      const qEl = document.createElement("blockquote");
      qEl.textContent = data.replyTo;
      item.prepend(qEl);
    }
    if (isStarred(d.id)) meta.textContent = "⭐ " + meta.textContent;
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
  if (!confirm("Delete this message?")) return;
  const isLast = messageDocs.at(-1)?.id === d.id;
  try {
    await deleteDoc(d.ref);
    if (isLast) await updateDoc(doc(db, "chats", activeChat.id), { lastMessage: "Message deleted" });
  } catch (err) {
    status("chatStatus", errorText(err));
  }
}

function showPresence() {
  if (!activeChat || activeChat.isGroup) return;
  const chat = chats.find(c => c.id === activeChat.id);
  const typing = Date.now() - (chat?.typing?.[activeChat.otherId] || 0) < 4000;
  if (typing) $("chatSubtitle").textContent = "typing...";
  else if (Date.now() - lastSeen < 70000) $("chatSubtitle").textContent = "Online" + (otherBio ? ` · ${otherBio}` : "");
  else if (lastSeen) $("chatSubtitle").textContent = "Last seen " + new Date(lastSeen).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  else $("chatSubtitle").textContent = otherBio || "Offline";
}
setInterval(showPresence, 2000);

function heartbeat() {
  if (me && !document.hidden) setDoc(doc(db, "users", me.uid), { lastActive: serverTimestamp() }, { merge: true }).catch(console.error);
}
setInterval(heartbeat, 30000);
onAuthStateChanged(auth, heartbeat);
document.addEventListener("visibilitychange", heartbeat);

$("messageInput").addEventListener("input", () => {
  if (!activeChat || Date.now() - typingSent < 2500) return;
  typingSent = Date.now();
  updateDoc(doc(db, "chats", activeChat.id), { [`typing.${me.uid}`]: typingSent }).catch(console.error);
});

/* Controls & Emojis */
function makeButton(text, label, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn";
  b.textContent = text;
  b.ariaLabel = b.title = label;
  b.onclick = onClick;
  return b;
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
search.placeholder = "Filter your chats...";
search.style.marginBottom = "8px";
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
for (const em of ["😀","😂","😍","😊","😢","😡","👍","🙏","❤️","🔥","🎉","👋",
  "🤣","😅","😉","😘","🥰","😎","🤔","😴","😭","😱","🥳","🤗","🙄","😇","🤩","😋",
  "👎","👏","🤝","💪","✌️","👌","💔","💯","✨","🌹","🎂","🎁","☕","🍕","⚽","🇧🇩"]) {
  emojis.append(makeButton(em, em, () => {
    if ($("messageInput").disabled) return;
    $("messageInput").value += em;
    $("messageInput").focus();
  }));
}
$("messageForm").before(emojis);
$("messageForm").prepend(makeButton("😊", "Emoji", () => emojis.classList.toggle("hidden")));

const actions = document.createElement("div");
actions.className = "emojis action-bar hidden";
$("messageForm").before(actions);

function clearAction() {
  if (editing) $("messageInput").value = "";
  replyTo = editing = null;
  actions.classList.add("hidden");
}

function showMenu(d) {
  const data = d.data();
  const close = () => actions.classList.add("hidden");
  const add = (t, fn) => actions.append(makeButton(t, t, () => { close(); fn(); }));
  clearAction();
  actions.replaceChildren();
  for (const em of ["👍", "❤️", "😂", "😮", "😢"]) {
    add(em, () => {
      const cur = data.reactions?.[me.uid];
      updateDoc(d.ref, { [`reactions.${me.uid}`]: cur === em ? deleteField() : em }).catch(e => status("chatStatus", errorText(e)));
    });
  }
  add("Reply", () => { replyTo = data.text.slice(0, 120); showNote("Replying to: " + replyTo); });
  add("Copy", () => navigator.clipboard.writeText(data.text).catch(console.error));
  add("Forward", () => forwardMessage(data));
  if (data.senderId === me.uid) {
    add("Edit", () => { editing = d; $("messageInput").value = data.text; showNote("Editing message"); });
    add("Delete", () => removeMessage(d));
  }
  add(isStarred(d.id) ? "Unstar" : "⭐ Star", () => toggleStar(d.id));
  add("📌 Pin", () => setPin({ id: d.id, text: (data.text || "").slice(0, 80) }));
  add("✕", clearAction);
  actions.classList.remove("hidden");
}

function showNote(text) {
  const note = document.createElement("span");
  note.textContent = text.slice(0, 60);
  actions.replaceChildren(note, makeButton("✕", "Cancel", clearAction));
  actions.classList.remove("hidden");
  $("messageInput").focus();
}

function notify(before) {
  unreadTotals = Object.fromEntries(chats.map(c => [c.id, c.unread?.[me.uid] || 0]));
  const total = Object.values(unreadTotals).reduce((a, b) => a + b, 0);
  document.title = total ? `(${total}) AHZ Messenger` : "AHZ Messenger";
  if (!before || !document.hidden || window.Notification?.permission !== "granted") return;
  for (const chat of chats) {
    if (unreadTotals[chat.id] > (before[chat.id] || 0)) {
      try { pushNote("AHZ Messenger", chat.lastMessage); } catch {}
    }
  }
}

document.querySelector(".sidebar-header").append(
  makeButton("🔔", "Notifications", async () => {
    if (!window.Notification) return status("chatStatus", "Not supported.");
    const res = await Notification.requestPermission();
    status("chatStatus", res === "granted" ? "Notifications enabled." : "Blocked.");
  }));

/* WebRTC Calls */
const rtcConfig = { iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] };
let call = null, stopIncoming = null;
const overlay = document.createElement("div");
overlay.className = "call-screen hidden";
overlay.innerHTML = `<p></p><video class="remote" autoplay playsinline></video><video class="local" autoplay playsinline muted></video><div></div>`;
document.body.append(overlay);
const [callText, remoteVideo, localVideo, callButtons] = overlay.children;

function callButton(text, run, extra = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "call-btn " + extra;
  b.textContent = text;
  b.onclick = run;
  return b;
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
  old.stopCand?.();
  old.stream?.getTracks().forEach(t => t.stop());
  old.pc?.close();
  remoteVideo.srcObject = localVideo.srcObject = null;
  overlay.classList.add("hidden");
  if (notifyOther && old.ref) updateDoc(old.ref, { status: "ended" }).catch(console.error);
}

async function prepare(current, video, isCaller) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
  if (call !== current) { stream.getTracks().forEach(t => t.stop()); return false; }
  current.stream = localVideo.srcObject = stream;
  const pc = current.pc = new RTCPeerConnection(rtcConfig);
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  pc.ontrack = (ev) => { remoteVideo.srcObject = ev.streams[0]; };
  pc.onicecandidate = (ev) => {
    if (ev.candidate && current.ref) {
      addDoc(collection(current.ref, isCaller ? "callerCandidates" : "calleeCandidates"), ev.candidate.toJSON()).catch(console.error);
    }
  };
  pc.onconnectionstatechange = () => {
    if (call !== current) return;
    if (pc.connectionState === "connected") { clearTimeout(current.timer); callText.textContent = "Connected"; }
    if (pc.connectionState === "failed") { endCall(); alert("Call failed."); }
  };
  return true;
}

function listenCandidates(current, isCaller) {
  const sub = isCaller ? "calleeCandidates" : "callerCandidates";
  current.stopCand = onSnapshot(collection(current.ref, sub), (snap) => {
    snap.docChanges().forEach(ch => {
      if (ch.type === "added" && current.pc?.remoteDescription) {
        current.pc.addIceCandidate(new RTCIceCandidate(ch.doc.data())).catch(console.error);
      }
    });
  });
}

function inCallButtons() {
  const mute = callButton("Mute", () => {
    const tr = call?.stream?.getAudioTracks()[0];
    if (!tr) return;
    tr.enabled = !tr.enabled;
    mute.textContent = tr.enabled ? "Mute" : "Unmute";
  });
  return [mute, callButton("End call", () => endCall(), "red")];
}

function watch(current, isCaller) {
  current.stop = onSnapshot(current.ref, async (snap) => {
    const data = snap.data();
    if (call !== current || !data) return;
    if (data.status === "ended") return endCall(false);
    if (isCaller && data.answer && !current.pc.currentRemoteDescription) {
      callText.textContent = "Connecting...";
      await current.pc.setRemoteDescription(new RTCSessionDescription(data.answer));
      listenCandidates(current, true);
    }
  }, console.error);
}

async function startCall(video) {
  if (!activeChat) return alert("Open a chat first.");
  if (activeChat.isGroup) return alert("Calls work in 1-on-1 chats.");
  if (call) return;
  const { id, otherId } = activeChat;
  const current = call = {};
  showCall("Calling " + $("chatTitle").textContent + "...", ...inCallButtons());
  try {
    const ref = doc(collection(db, "calls"));
    current.ref = ref;
    if (!(await prepare(current, video, true))) return;
    const offer = await current.pc.createOffer();
    await current.pc.setLocalDescription(offer);
    if (call !== current) return;
    await setDoc(ref, {
      chatId: id, from: me.uid, to: otherId, fromName: myName, video,
      offer: { type: offer.type, sdp: offer.sdp }, status: "ringing", createdAt: serverTimestamp()
    });
    watch(current, true);
    current.timer = setTimeout(() => { endCall(); alert("No answer."); }, 45000);
  } catch (err) {
    endCall();
    alert("Call error: " + err.message);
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
      if (!(await prepare(current, data.video, false))) return;
      await current.pc.setRemoteDescription(new RTCSessionDescription(data.offer));
      const answer = await current.pc.createAnswer();
      await current.pc.setLocalDescription(answer);
      if (call !== current) return;
      await updateDoc(ref, { answer: { type: answer.type, sdp: answer.sdp }, status: "accepted" });
      listenCandidates(current, false);
    } catch (err) {
      endCall();
      alert("Answer error: " + err.message);
    }
  }, "green");
  showCall(`${data.fromName} - incoming ${data.video ? "video" : "audio"} call`, accept, callButton("Decline", () => endCall(), "red"));
  watch(current, false);
  navigator.vibrate?.([500, 300, 500]);
  if (document.hidden) pushNote("Incoming call", data.fromName + " is calling you");
}

onAuthStateChanged(auth, (user) => {
  stopIncoming?.();
  endCall(false);
  if (!user) return;
  const ringing = query(collection(db, "calls"), where("to", "==", user.uid), where("status", "==", "ringing"));
  stopIncoming = onSnapshot(ringing, (snap) => {
    for (const d of snap.docs) {
      const created = d.data({ serverTimestamps: "estimate" }).createdAt?.toMillis() || 0;
      if (Date.now() - created < 60000) incoming(d.ref, d.data());
    }
  }, console.error);
});

$("logoutButton").onclick = () => { endCall(); signOut(auth); };
window.addEventListener("pagehide", () => endCall());
header.lastChild.before(
  makeButton("📞", "Audio call", () => startCall(false)),
  makeButton("📹", "Video call", () => startCall(true)));

/* Media & Voice */
const photoInput = document.createElement("input");
photoInput.type = "file";
photoInput.accept = "image/*";
photoInput.hidden = true;
document.body.append(photoInput);
$("messageForm").prepend(makeButton("📷", "Send photo", () => activeChat ? photoInput.click() : alert("Open a chat first.")));

async function compress(file, maxDim = 800, quality = 0.6) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

photoInput.onchange = async () => {
  const file = photoInput.files[0];
  photoInput.value = "";
  if (!file || !activeChat) return;
  try {
    const image = await compress(file);
    if (image.length > 250000) return alert("Photo too large.");
    await sendExtra(activeChat.id, "📷 Photo", { image });
  } catch (err) {
    alert("Photo error: " + err.message);
  }
};

const forgot = makeButton("Forgot password?", "Forgot password", async () => {
  const email = $("email").value.trim();
  if (!email) return status("authMessage", "Enter your email first.");
  try {
    await sendPasswordResetEmail(auth, email);
    status("authMessage", "Reset link sent! Check Inbox & Spam.");
  } catch (err) {
    status("authMessage", errorText(err));
  }
});
forgot.style.fontSize = "14px";
$("authButton").after(forgot);

let recorder = null;
const mic = makeButton("🎤", "Voice message", async () => {
  if (recorder) return recorder.state === "recording" && recorder.stop();
  if (!activeChat) return alert("Open a chat first.");
  const chatId = activeChat.id;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const cur = recorder = new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
    const timer = setTimeout(() => cur.state === "recording" && cur.stop(), 30000);
    cur.ondataavailable = (ev) => chunks.push(ev.data);
    cur.onstop = () => {
      clearTimeout(timer);
      stream.getTracks().forEach(t => t.stop());
      recorder = null;
      mic.textContent = "🎤";
      if (!confirm("Send this voice message?")) return;
      const reader = new FileReader();
      reader.onload = async () => {
        if (reader.result.length > 250000) return alert("Recording too large.");
        try { await sendExtra(chatId, "🎤 Voice message", { audio: reader.result }); }
        catch (err) { alert("Send error: " + err.message); }
      };
      reader.readAsDataURL(new Blob(chunks, { type: cur.mimeType }));
    };
    cur.start();
    mic.textContent = "⏹️";
  } catch (err) {
    recorder = null;
    alert("Mic error: " + err.message);
  }
});
$("messageForm").prepend(mic);

function sendExtra(chatId, text, extra) {
  const batch = writeBatch(db);
  batch.set(doc(collection(db, "chats", chatId, "messages")), {
    text, ...extra, senderId: me.uid, senderName: myName, createdAt: serverTimestamp()
  });
  batch.update(doc(db, "chats", chatId), {
    lastMessage: text.slice(0, 100), updatedAt: serverTimestamp(), ...buildUnreadUpdates(chatId)
  });
  return batch.commit();
}

function forwardMessage(data) {
  const extra = { ...(data.image && { image: data.image }), ...(data.audio && { audio: data.audio }) };
  actions.replaceChildren(...chats.map((chat) => {
    const isGroup = !!chat.isGroup;
    const otherId = isGroup ? null : chat.members.find(id => id !== me.uid);
    const name = isGroup ? chat.groupName : (chat.names?.[otherId] || "User");
    return makeButton("➡️ " + name, "Forward to " + name, async () => {
      clearAction();
      try { await sendExtra(chat.id, data.text, extra); }
      catch (err) { alert("Forward error: " + err.message); }
    });
  }), makeButton("✕", "Cancel", clearAction));
  actions.classList.remove("hidden");
}

/* Search & Wallpaper */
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
  makeButton("🔍", "Search messages", () => { finder.classList.toggle("hidden"); finder.value = ""; filterMessages(); }),
  makeButton("🎨", "Wallpaper", () => { paper = (paper + 1) % papers.length; localStorage.setItem("paper", paper); applyPaper(); }));

/* Ringtone */
let audioContext = null;
document.addEventListener("click", () => { audioContext ||= new AudioContext(); audioContext.resume(); });
setInterval(() => {
  const ringing = !overlay.classList.contains("hidden") && callButtons.querySelector(".green");
  if (!ringing || audioContext?.state !== "running") return;
  const tone = audioContext.createOscillator();
  tone.frequency.value = 700;
  tone.connect(audioContext.destination);
  tone.start();
  tone.stop(audioContext.currentTime + 0.6);
}, 1500);

/* Notifications */
async function pushNote(title, body) {
  if (window.Notification?.permission !== "granted") return;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, { body, icon: "icon.svg" });
  } catch (err) {
    console.error(err);
  }
}

/* Star (saved on this device) */
const starKey = () => "stars:" + me.uid;
function getStars() {
  try { return JSON.parse(localStorage.getItem(starKey())) || []; } catch { return []; }
}
function isStarred(id) { return getStars().includes(id); }
function toggleStar(id) {
  const list = getStars();
  localStorage.setItem(starKey(), JSON.stringify(list.includes(id) ? list.filter(x => x !== id) : [...list, id]));
  renderMessages();
}
header.lastChild.before(makeButton("⭐", "Starred messages", () => {
  if (!activeChat) return;
  starOnly = !starOnly;
  renderMessages();
}));

/* Pin */
const pinBar = document.createElement("div");
pinBar.style.cssText = "display:none;gap:8px;align-items:center;padding:6px 12px;cursor:pointer;border-bottom:1px solid #ccc";
const pinText = document.createElement("span");
pinText.style.flex = "1";
pinBar.append(pinText, makeButton("✕", "Unpin", (e) => { e.stopPropagation(); setPin(null); }));
header.after(pinBar);
pinBar.onclick = () => {
  const id = chats.find(c => c.id === activeChat?.id)?.pinned?.id;
  const item = [...$("messages").querySelectorAll(".message")].find(m => m.dataset.id === id);
  item?.scrollIntoView({ behavior: "smooth", block: "center" });
};
function showPin() {
  const pin = chats.find(c => c.id === activeChat?.id)?.pinned;
  pinBar.style.display = pin ? "flex" : "none";
  pinText.textContent = pin ? "📌 " + pin.text : "";
}
function setPin(pin) {
  updateDoc(doc(db, "chats", activeChat.id), { pinned: pin || deleteField() })
    .catch(err => status("chatStatus", errorText(err)));
}

/* Profile photo button */
const photoBtn = makeButton("📷 Change photo", "Change profile photo", () => $("avatarInput").click());
photoBtn.style.fontSize = "14px";
$("saveProfileButton").before(photoBtn);

/* Story (24 hours) */
const storyBar = document.createElement("div");
storyBar.style.cssText = "display:flex;gap:8px;overflow-x:auto;padding:6px 0;flex-shrink:0";
search.before(storyBar);
const storyWatch = new Map(), people = new Map();
let storyOwner = "";

const storyInput = document.createElement("input");
storyInput.type = "file";
storyInput.accept = "image/*";
storyInput.hidden = true;
document.body.append(storyInput);

const viewer = document.createElement("div");
viewer.style.cssText = "display:none;position:fixed;inset:0;z-index:999;background:#000e;color:#fff;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:20px;text-align:center;font-size:22px";
viewer.onclick = () => { viewer.style.display = "none"; };
document.body.append(viewer);

function saveStory(story) {
  setDoc(doc(db, "users", me.uid), { story: { ...story, at: Date.now() } }, { merge: true })
    .then(() => status("chatStatus", "Story added."))
    .catch(err => alert(errorText(err)));
}
storyInput.onchange = async () => {
  const file = storyInput.files[0];
  storyInput.value = "";
  if (!file) return;
  try {
    const image = await compress(file);
    if (image.length > 250000) return alert("Photo too large.");
    saveStory({ image, text: "" });
  } catch (err) {
    alert("Story error: " + err.message);
  }
};

function viewStory(user) {
  const title = document.createElement("strong");
  title.textContent = user.name;
  const body = document.createElement(user.story.image ? "img" : "p");
  if (user.story.image) {
    body.src = user.story.image;
    body.style.cssText = "max-width:100%;max-height:75vh";
  } else body.textContent = user.story.text;
  viewer.replaceChildren(title, body);
  viewer.style.display = "flex";
}

function renderStories() {
  const addText = makeButton("✏️ Story", "Text story", () => {
    const text = prompt("Write your story")?.trim();
    if (text) saveStory({ text: text.slice(0, 200), image: "" });
  });
  const addPhoto = makeButton("🖼️ Story", "Photo story", () => storyInput.click());
  addText.style.fontSize = addPhoto.style.fontSize = "13px";
  const items = [...people].filter(([, u]) => Date.now() - (u.story?.at || 0) < 86400000)
    .map(([uid, u]) => makeButton("🟣 " + (uid === me?.uid ? "My story" : u.name), "View story", () => viewStory(u)));
  storyBar.replaceChildren(addText, addPhoto, ...items);
}

function syncStories() {
  if (storyOwner !== (me?.uid || "")) {
    storyWatch.forEach(stop => stop());
    storyWatch.clear();
    people.clear();
    storyOwner = me?.uid || "";
  }
  if (!me) return;
  const ids = new Set([me.uid]);
  chats.filter(c => !c.isGroup).forEach(c => ids.add(c.members.find(id => id !== me.uid)));
  for (const id of ids) {
    if (!id || storyWatch.has(id)) continue;
    storyWatch.set(id, onSnapshot(doc(db, "users", id), (snap) => {
      people.set(id, snap.data() || {});
      renderStories();
    }, console.error));
  }
  renderStories();
}
new MutationObserver(syncStories).observe($("chatList"), { childList: true });

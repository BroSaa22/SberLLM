import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { ArrowUp, CircleAlert, Compass, History, Menu, MessageSquare, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { CATALOG, responseSchema } from '../shared/contract.mjs';
import TripSurface from './TripSurface.jsx';
import { Itinerary, TripOptions } from './Itinerary.jsx';
import Discover from './Discover.jsx';
import { loadChats, saveChats } from './chat-storage.mjs';

const LEGACY_STORAGE = 'sochi.holidays.v1';

const newChat = () => ({ id: crypto.randomUUID(), entries: [] });
const titleOf = (chat) => chat.entries.find(({ role }) => role === 'user')?.content ?? 'Новый чат';
const fromMarkdown = (payload) => typeof payload === 'string' ? payload : payload.markdown;
const withoutWeatherLink = (content) => content.replace(/\s*\[Open[-‑ ]Meteo\]\(https?:\/\/(?:[\w-]+\.)*open-meteo\.com(?:\/[^\s)]*)?\)/giu, '');
const responseData = (response) => response?.payload.messages?.[2]?.updateDataModel?.value;
const markdownComponents = {
  a: ({ node: _node, href, children, ...props }) => /^\/trip\/[A-Za-z0-9_-]+\/?$/u.test(href ?? '') ?
    'Публичная ссылка на маршрут отключена.' : <a href={href} {...props}>{children}</a>,
};

export async function readWorkspace() {
  try {
    const saved = await loadChats();
    if (Array.isArray(saved?.chats) && saved.chats.some(({ id }) => id === saved.activeId)) return saved;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_STORAGE));
    if (legacy?.entries?.length) {
      const chat = { ...newChat(), entries: legacy.entries };
      const index = chat.entries.findLastIndex(({ format }) => format === 'a2ui');
      if (index >= 0 && legacy.route?.format === 'a2ui' && responseSchema.safeParse(legacy.route).success) {
        chat.entries[index] = { ...chat.entries[index], response: legacy.route };
      }
      return { chats: [chat], activeId: chat.id };
    }
  } catch {
    // The active chat also works without browser storage.
  }
  const chat = newChat();
  return { chats: [chat], activeId: chat.id };
}

async function fetchPayload(url, options) {
  const reply = await fetch(url, options);
  const body = await reply.json().catch(() => null);
  if (reply.status === 500) throw new Error();
  if (!reply.ok) throw new Error(body?.error || 'Сервис временно недоступен. Попробуйте ещё раз.');
  return responseSchema.parse(body);
}

function Brand({ className = '' }) {
  return <span className={'brand-mark ' + className} aria-hidden="true"><Compass strokeWidth={1.65} /></span>;
}

const chatCatalog = { Itinerary, TripOptions };
function A2UISurface({ response, active, onCommand, onDay, pending, initialDay }) {
  const [, update, model] = response.payload.messages;
  const root = update.updateComponents.components.find(({ id }) => id === 'root');
  const data = model.updateDataModel.value;
  if (root.component === 'TripWorkspace') return <TripSurface response={response} />;
  const View = Object.hasOwn(chatCatalog, root.component) && chatCatalog[root.component];
  return View ? <View data={data[root.content.path.slice(1)]} onCommand={active ? onCommand : undefined}
    onDay={active ? onDay : undefined} pending={pending} initialDay={initialDay} /> : null;
}

export default function App({ initialWorkspace }) {
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [sidebar, setSidebar] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [discover, setDiscover] = useState();
  const [discoverFailed, setDiscoverFailed] = useState(false);
  const [discoverAttempt, setDiscoverAttempt] = useState(0);
  const inputRef = useRef(null);
  const menuRef = useRef(null);
  const scrollRef = useRef(null);
  const lastUserRef = useRef(null);
  const working = useRef(false);

  const chat = workspace.chats.find(({ id }) => id === workspace.activeId);
  const welcome = chat.entries.length === 0;
  const lastUserIndex = chat.entries.findLastIndex(({ role }) => role === 'user');
  const activePlanIndex = chat.entries.findLastIndex(({ response }) => responseData(response)?.plan);
  const optionsIndex = chat.entries.findLastIndex(({ response }) => responseData(response)?.options);
  const error = chat.failure ?? chat.inFlight;
  const saved = [...workspace.chats].reverse().filter(({ entries }) => entries.length);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/venues', { signal: controller.signal }).then((response) => {
      if (!response.ok) throw new Error('Catalog unavailable');
      return response.json();
    }).then(setDiscover).catch(() => {
      if (!controller.signal.aborted) setDiscoverFailed(true);
    });
    return () => controller.abort();
  }, [discoverAttempt]);

  useEffect(() => {
    let active = true;
    saveChats(workspace).then(() => { if (active) setStorageError(false); },
      () => { if (active) setStorageError(true); });
    return () => { active = false; };
  }, [workspace]);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    if (pending || error) scroll.scrollTop = scroll.scrollHeight;
    else if (lastUserRef.current) scroll.scrollTop = lastUserRef.current.offsetTop - 22;
  }, [chat.entries, pending, error]);

  useEffect(() => {
    const desktop = matchMedia('(min-width: 761px)');
    const onResize = () => { if (desktop.matches) menuRef.current?.close(); };
    desktop.addEventListener('change', onResize);
    return () => desktop.removeEventListener('change', onResize);
  }, []);

  function updateChat(update) {
    setWorkspace((state) => ({ ...state, chats: state.chats.map((item) => item.id === chat.id ? update(item) : item) }));
  }

  function showChat(id) {
    if (working.current) return;
    setWorkspace((state) => ({ ...state, activeId: id }));
    setDraft('');
    menuRef.current?.close();
    setSidebar(false);
  }

  function start() {
    if (working.current) return;
    const next = newChat();
    setWorkspace((state) => ({ chats: [...state.chats.filter(({ entries }) => entries.length), next], activeId: next.id }));
    setDraft('');
    menuRef.current?.close();
    setSidebar(false);
  }

  async function deleteChat(id) {
    if (working.current) return;
    working.current = true;
    setDeleting(true);
    setHistoryError('');
    try {
      const result = await fetch('/api/chats/' + encodeURIComponent(id), {
        method: 'DELETE', signal: AbortSignal.timeout(10000),
      });
      if (!result.ok) throw new Error('Chat deletion failed');
      setWorkspace((state) => {
        const chats = state.chats.filter((item) => item.id !== id);
        if (state.activeId !== id) return { ...state, chats };
        const next = newChat();
        return { chats: [...chats, next], activeId: next.id };
      });
      if (chat.id === id) setDraft('');
    } catch {
      setHistoryError('Не удалось удалить чат. Попробуйте ещё раз.');
    } finally {
      working.current = false;
      setDeleting(false);
    }
  }

  async function send(text, retry = false) {
    const message = text.trim();
    if (!message || working.current) return;
    working.current = true;
    setPending(true);
    const history = chat.entries.flatMap((entry, index) => {
      const assistant = chat.entries[index + 1];
      return entry.role === 'user' && assistant?.role === 'assistant' ? [
        { role: 'user', content: entry.content.slice(0, 2000) },
        { role: 'assistant', content: assistant.content.slice(0, 2000) },
      ] : [];
    }).slice(-8);
    const body = retry ? error.body : {
      chatId: chat.id, requestId: crypto.randomUUID(), message, history, focusedDay: chat.focusedDay, supportedCatalogIds: [CATALOG],
    };
    updateChat((state) => ({
      ...state, failure: null, inFlight: { body, detail: 'Соединение прервалось. Повторите отправку.' },
      entries: retry ? state.entries : [...state.entries, { role: 'user', content: message }],
    }));
    if (!retry) setDraft('');
    try {
      const result = await fetchPayload('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(85000),
      });
      const compiled = result.format === 'a2ui';
      const content = compiled ? result.payload.summary : fromMarkdown(result.payload);
      const next = compiled ? responseData(result)?.plan : undefined;
      const previous = responseData(chat.entries[activePlanIndex]?.response)?.plan;
      const changed = next?.days.length === previous?.days.length && next?.days.flatMap((day, index) =>
        JSON.stringify(day) !== JSON.stringify(previous.days[index]) ? [index] : []);
      const initialDay = changed?.length === 1 ? changed[0] : undefined;
      updateChat((state) => ({
        ...state, failure: null, inFlight: null,
        focusedDay: initialDay ?? (next && state.focusedDay >= next.days.length ? undefined : state.focusedDay),
        entries: [...state.entries, { role: 'assistant', content, ...(compiled && { response: result, initialDay }) }],
      }));
    } catch (failure) {
      const detail = failure.name === 'TimeoutError' ? 'Планировщик отвечает дольше обычного.' :
        failure.name === 'TypeError' ? 'Связь с планировщиком прервалась.' :
          failure.name === 'ZodError' ? 'Планировщик вернул ответ, который не удалось открыть.' : failure.message;
      updateChat((state) => ({ ...state, inFlight: null, failure: { body, detail } }));
    } finally {
      working.current = false;
      setPending(false);
    }
  }

  function menu(close) {
    return <>
      <div className="sidebar-heading">
        <div className="sidebar-brand"><Brand /><strong>SOCHI<span>.AI</span></strong></div>
        <button type="button" className="icon-button" aria-label="Закрыть меню" onClick={close}><X size={20} /></button>
      </div>
      <nav className="sidebar-nav" aria-label="Меню SOCHI.AI">
        <button type="button" className="new-chat" disabled={pending} onClick={start}><Plus size={19} /> Новый чат</button>
        <button type="button" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}><History size={18} /> История</button>
        {historyOpen && <div className="history-list">
          {saved.length ? saved.map((item) => <div className="history-row" key={item.id}><button type="button" disabled={pending || deleting}
            aria-current={item.id === chat.id ? 'page' : undefined} title={titleOf(item)} onClick={() => showChat(item.id)}>
            <MessageSquare size={15} /><span>{titleOf(item)}</span></button>
            <button type="button" className="history-delete" disabled={pending || deleting}
              aria-label={'Удалить чат «' + titleOf(item) + '»'} title="Удалить чат"
              onClick={() => deleteChat(item.id)}><Trash2 size={15} /></button></div>) : <p>Здесь появятся ваши чаты.</p>}
          {historyError && <p role="alert">{historyError}</p>}
        </div>}
      </nav>
    </>;
  }

  return <div className={'app' + (sidebar ? '' : ' sidebar-closed')}>
    {sidebar && <aside className="desktop-sidebar">{menu(() => setSidebar(false))}</aside>}
    <dialog ref={menuRef} className="mobile-menu" aria-label="Меню SOCHI.AI" onClick={(event) => {
      if (event.target === event.currentTarget) menuRef.current.close();
    }}>
      <div className="mobile-menu-content">{menu(() => menuRef.current.close())}</div>
    </dialog>
    <main className="main">
      <header className="topbar"><div className="topbar-left">
        <button type="button" className="icon-button mobile-toggle" aria-label="Открыть меню" onClick={() => menuRef.current.showModal()}><Menu size={22} /></button>
        {!sidebar && <button type="button" className="icon-button desktop-toggle" aria-label="Открыть меню" onClick={() => setSidebar(true)}><Menu size={22} /></button>}
        <span className="topbar-title">{welcome ? 'SOCHI.AI' : titleOf(chat)}</span>
      </div></header>
      <section className={'chat' + (welcome ? ' chat-welcome' : '')} aria-label="Чат планировщика">
        {welcome ? <div className="welcome">
          <Brand className="welcome-mark" />
          <h1>Выходные в Сочи</h1>
          <p>Соберите маршрут с картой и сметой или спросите совета о поездке.</p>
        </div> : <div className="chat-scroll" ref={scrollRef}>
          <div className="messages">
            {chat.entries.map((entry, index) => entry.role === 'user' ?
              <div className="user-message" key={index} ref={index === lastUserIndex ? lastUserRef : null}>{entry.content}</div> :
              <article className="assistant-message" data-format={entry.response ? 'a2ui' : 'markdown'} key={index}>
                <div className="assistant-identity"><Brand /> <strong>SOCHI.AI</strong></div>
                <div className="markdown"><ReactMarkdown skipHtml components={markdownComponents}>{withoutWeatherLink(entry.content)}</ReactMarkdown></div>
                {responseData(entry.response)?.plan && index < activePlanIndex ?
                  <details className="previous-route"><summary>Предыдущая версия маршрута</summary>
                    <A2UISurface response={entry.response} initialDay={entry.initialDay} />
                  </details> :
                  entry.response && <A2UISurface response={entry.response} active={index === activePlanIndex || index === optionsIndex && optionsIndex > activePlanIndex}
                    initialDay={entry.initialDay} onDay={(day) => updateChat((state) => ({ ...state, focusedDay: day }))} onCommand={send} pending={pending} />}
              </article>)}
            {pending && <div role="status" className="pending"><span /> Готовлю ответ…</div>}
            {error && !pending && <div className="chat-error" role="alert"><CircleAlert size={20} /><div>
              <strong>Не удалось получить ответ</strong>
              {error.detail && error.detail !== 'Не удалось собрать маршрут. Попробуйте ещё раз.' && <p>{error.detail}</p>}
              <button type="button" onClick={() => send(error.body.message, true)}><RotateCcw size={15} /> Повторить отправку</button>
            </div></div>}
          </div>
        </div>}
        <div className="composer-wrap">
          {storageError && <p role="status">Браузер не смог сохранить историю. Она доступна в этой вкладке.</p>}
          <form className="composer" onSubmit={(event) => { event.preventDefault(); send(draft); }}>
          <textarea aria-label="Сообщение планировщику" rows={1} placeholder="Опишите поездку или измените маршрут…"
            ref={inputRef} value={draft} maxLength={1500} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send(draft);
              }
            }} />
          <button type="submit" className="send" disabled={pending || deleting || !draft.trim()} aria-label="Отправить сообщение"><ArrowUp size={21} /></button>
        </form></div>
        {welcome && <Discover data={discover} failed={discoverFailed}
          reload={() => { setDiscoverFailed(false); setDiscoverAttempt(discoverAttempt + 1); }}
          openRoute={(title) => send('Открой маршрут «' + title + '»')} />}
      </section>
    </main>
  </div>;
}



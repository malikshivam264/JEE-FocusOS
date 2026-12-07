import React, { useState, useRef, useEffect } from 'react';
import { MessageSquare, X, Send, Trash2, Loader2 } from 'lucide-react';
import { MathText } from './MathText';

import { getProfileChatKey } from '../utils/storage';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}

interface JeeChatDrawerProps {
  profileId: string;
  resetCounter?: number;
}

const QUICK_PROMPTS = [
  'Explain Gauss Law spherical cavity trick',
  'Aldol vs Cannizzaro reaction quick summary',
  'King property in Definite Integration with example',
  'How to revise Inorganic NCERT efficiently?',
];

const WELCOME_MSG: ChatMessage = {
  id: 'welcome',
  role: 'model',
  text: 'Ask me any Physics, Chemistry, or Maths concept, derivation, formula shortcut, or JEE exam strategy. Equations render cleanly in KaTeX — e.g. $E = mc^2$ or $\\Delta G^\\circ = -RT\\ln K$.',
};

function loadChatForProfile(profileId: string): ChatMessage[] {
  try {
    const saved = localStorage.getItem(getProfileChatKey(profileId));
    if (saved) {
      const parsed = JSON.parse(saved) as ChatMessage[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return [WELCOME_MSG];
}

export const JeeChatDrawer: React.FC<JeeChatDrawerProps> = ({ profileId, resetCounter = 0 }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [language, setLanguage] = useState<'english' | 'hinglish'>('english');
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadChatForProfile(profileId));

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const loadedProfileIdRef = useRef<string>(profileId);

  useEffect(() => {
    loadedProfileIdRef.current = profileId;
    setMessages(loadChatForProfile(profileId));
    setError(null);
  }, [profileId, resetCounter]);

  useEffect(() => {
    if (loadedProfileIdRef.current !== profileId) return;
    try {
      localStorage.setItem(getProfileChatKey(profileId), JSON.stringify(messages.slice(-30)));
    } catch {
      // ignore
    }
  }, [messages, profileId]);

  useEffect(() => {
    if (isOpen && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isOpen, loading]);

  const sendMessage = async (promptText?: string) => {
    const content = (promptText ?? input).trim();
    if (!content || loading) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: content,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setError(null);
    setLoading(true);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language,
          messages: nextHistory
            .filter((m) => m.id !== 'welcome')
            .map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Chat request failed.');
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now()}`,
          role: 'model',
          text: data.reply || 'No response received.',
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach JEE Mentor.');
    } finally {
      setLoading(false);
    }
  };

  const clearChat = () => {
    setMessages([
      {
        id: 'welcome',
        role: 'model',
        text: 'Chat cleared. Ask your next JEE Physics, Chemistry, or Maths question.',
      },
    ]);
    setError(null);
  };

  return (
    <>
      {/* Floating Chat Trigger Button */}
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 h-12 px-4 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm shadow-xl shadow-black/40 flex items-center gap-2 transition-transform active:scale-95"
          aria-label="Open JEE Mentor Chat"
        >
          <MessageSquare className="w-4 h-4" />
          <span>JEE Chat</span>
        </button>
      )}

      {/* Slide-over / Bottom Sheet Chat Drawer */}
      {isOpen && (
        <div className="fixed inset-0 z-50 flex justify-end items-end sm:items-stretch bg-black/60 backdrop-blur-xs">
          <div className="w-full sm:max-w-md h-[86vh] sm:h-full bg-[#0D121D] border-t sm:border-t-0 sm:border-l border-[#1E2638] rounded-t-3xl sm:rounded-none flex flex-col shadow-2xl">
            {/* Drawer Header */}
            <div className="px-5 py-4 border-b border-[#1E2638] flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">JEE Mentor Chat</h2>
                <p className="text-xs text-slate-400">KaTeX equations · Physics, Chem & Maths</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="inline-flex p-0.5 rounded-lg bg-[#090C12] border border-[#1E2638]">
                  <button
                    onClick={() => setLanguage('english')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                      language === 'english' ? 'bg-[#1D273B] text-white' : 'text-slate-400'
                    }`}
                  >
                    EN
                  </button>
                  <button
                    onClick={() => setLanguage('hinglish')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                      language === 'hinglish' ? 'bg-[#1D273B] text-amber-300' : 'text-slate-400'
                    }`}
                  >
                    Hinglish
                  </button>
                </div>
                <button
                  onClick={clearChat}
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-400 hover:bg-[#192234]"
                  title="Clear chat"
                  aria-label="Clear chat"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setIsOpen(false)}
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-[#192234]"
                  aria-label="Close chat"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Messages Scroll Area */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-amber-500 text-slate-950 font-medium'
                        : 'bg-[#141B2B] border border-[#1F293E] text-slate-200'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      msg.text
                    ) : (
                      <MathText text={msg.text} />
                    )}
                  </div>
                </div>
              ))}

              {loading && (
                <div className="flex justify-start">
                  <div className="rounded-2xl px-4 py-3 bg-[#141B2B] border border-[#1F293E] text-xs text-slate-400 flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                    Working through the math...
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-xl px-3.5 py-2.5 bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
                  {error}
                </div>
              )}

              {/* Quick Prompts on empty/fresh chat */}
              {messages.length <= 1 && !loading && (
                <div className="pt-2 space-y-2">
                  <p className="text-xs text-slate-500">Quick JEE doubts</p>
                  <div className="flex flex-col gap-2">
                    {QUICK_PROMPTS.map((q) => (
                      <button
                        key={q}
                        onClick={() => void sendMessage(q)}
                        className="text-left px-3.5 py-2.5 rounded-xl bg-[#111622] hover:bg-[#192234] border border-[#1E2638] text-xs text-slate-300 transition-colors"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Input Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage();
              }}
              className="p-4 border-t border-[#1E2638] bg-[#0B0F19] pb-safe"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    language === 'hinglish'
                      ? 'Ask in Hinglish or English...'
                      : 'Ask any Physics, Chem, or Maths doubt...'
                  }
                  className="flex-1 h-11 px-4 rounded-xl bg-[#111622] border border-[#23304A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60"
                />
                <button
                  type="submit"
                  disabled={!input.trim() || loading}
                  className="h-11 w-11 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 flex items-center justify-center shrink-0 transition-colors"
                  aria-label="Send message"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};

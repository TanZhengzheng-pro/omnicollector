

import React, { useState, useRef, useEffect } from 'react';
import { ViewMode } from '../types';
import { useI18n } from '../i18n';

interface SidebarProps {
  currentView: ViewMode | string;
  setView: (view: ViewMode | string) => void;
  diversionTabs: string[];
  onAddDiversionTab: (name: string) => void;
  onRemoveDiversionTab: (name: string) => void;
  availableDiversionTags: string[];
  // New props for responsive design
  isOpen: boolean;
  onClose: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ 
  currentView, 
  setView, 
  diversionTabs, 
  onAddDiversionTab,
  onRemoveDiversionTab,
  availableDiversionTags,
  isOpen, // New prop
  onClose // New prop
}) => {
  const { t, language, setLanguage } = useI18n();
  const [isAdding, setIsAdding] = useState(false);
  const [newTabName, setNewTabName] = useState('');
  const [history, setHistory] = useState<string[]>(() => {
    const saved = localStorage.getItem('omni-sidebar-history');
    return saved ? JSON.parse(saved) : [];
  });
  const [showHistory, setShowHistory] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const menuItems = [
    { id: ViewMode.DASHBOARD, label: t('dashboard'), icon: '📊' },
    { id: ViewMode.LIBRARY, label: t('myKnowledgeBase'), icon: '📚' },
    { id: ViewMode.QA, label: t('knowledgeQa'), icon: '💬' },
    { id: ViewMode.IMPORT, label: t('importContent'), icon: '📥' },
    { id: ViewMode.LOCAL, label: t('localRead'), icon: '🗂️' },
  ];

  const addToHistory = (term: string) => {
    const newHistory = [term, ...history.filter(h => h !== term)].slice(0, 10);
    setHistory(newHistory);
    localStorage.setItem('omni-sidebar-history', JSON.stringify(newHistory));
  };

  const handleAdd = (name: string) => {
    const trimmed = name.trim();
    if (trimmed) {
      onAddDiversionTab(trimmed);
      addToHistory(trimmed);
      setNewTabName('');
      setIsAdding(false);
      setShowHistory(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    handleAdd(newTabName);
  };

  const suggestions = availableDiversionTags.filter(tag => 
    !diversionTabs.includes(tag) && 
    tag.toLowerCase().includes(newTabName.toLowerCase())
  );

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        if (!newTabName) setIsAdding(false);
        setShowHistory(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [newTabName]);

  return (
    <div 
      className={`
        fixed top-2 left-2 h-[calc(100vh-1rem)] w-64 rounded-3xl bg-[#E5E7EB]/72 border border-[#D1D5DB]/85 p-4 flex flex-col z-[200] shadow-lg ${isAdding ? 'overflow-visible' : 'overflow-y-auto'} text-[#17171B] backdrop-blur-[3px]
        transition-transform duration-300 ease-out
        ${isOpen ? 'translate-x-0' : '-translate-x-full'}
        lg:sticky lg:top-2 lg:h-[calc(100vh-1rem)] lg:translate-x-0 lg:flex lg:w-64 lg:z-auto lg:shadow-sm
      `}
      ref={menuRef}
    >
      <div className="flex items-center gap-2 mb-8 px-2">
        <h1 className="text-xl font-bold text-[#17171B] tracking-tight">OmniCollector</h1>
        <select
          className="ml-auto text-[11px] border border-[#9CA3AF] rounded-md px-1.5 py-1 bg-white/75 text-[#17171B]"
          value={language}
          onChange={(e) => setLanguage(e.target.value as any)}
          aria-label={t('language')}
        >
          <option value="en">{t('english')}</option>
          <option value="zh">{t('chinese')}</option>
          <option value="ja">{t('japanese')}</option>
        </select>
        {/* Close button for mobile */}
        <button 
          onClick={onClose} 
          className="lg:hidden ml-auto p-1.5 rounded-full text-[#17171B] hover:bg-white/40 hover:text-[#17171B] transition-colors"
          aria-label="Close sidebar"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
        </button>
      </div>
      
      <div className="mb-2 px-2 text-[10px] font-bold text-[#47444A] uppercase tracking-widest">{t('coreFeatures')}</div>
      <nav className="space-y-1 mb-8">
        {menuItems.map((item) => (
          <button
            key={item.id}
            onClick={() => { setView(item.id); onClose(); }} // Close sidebar on navigation
            className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-all ${
              currentView === item.id 
                ? 'bg-[#E5E7EB]/78 border border-[#D1D5DB]/85 text-[#17171B] shadow-sm' 
                : 'text-[#17171B] hover:bg-white/45'
            }`}
          >
            <span className="text-lg">{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>

      <div className="flex items-center justify-between px-2 mb-2">
        <div className="text-[10px] font-bold text-[#47444A] uppercase tracking-widest">{t('diversionPathSilver')}</div>
        <button 
          onClick={() => setIsAdding(!isAdding)}
          className={`transition-all ${isAdding ? 'text-[#17171B] rotate-45' : 'text-[#6B7280] hover:text-[#17171B]'}`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M12 4v16m8-8H4" /></svg>
        </button>
      </div>

      <nav className={`flex-1 space-y-1 ${isAdding ? 'overflow-y-auto' : 'overflow-y-auto'} custom-scrollbar relative ${isAdding ? 'pb-6' : ''}`}>
        {isAdding && (
          <div className="px-2 mb-4 animate-in slide-in-from-top-2 duration-200">
            <form onSubmit={handleSubmit} className="relative">
              <input 
                autoFocus
                type="text" 
                placeholder={t('searchOrCreatePath')}
                className="w-full px-3 py-2 text-xs border border-[#9CA3AF] rounded-lg outline-none focus:ring-2 focus:ring-[#DFA8CA] shadow-sm bg-white/80 text-[#17171B]"
                value={newTabName}
                onFocus={() => setShowHistory(true)}
                onChange={(e) => setNewTabName(e.target.value)}
              />
              {(showHistory || suggestions.length > 0) && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-[#F3F4F6]/95 border border-[#D1D5DB] rounded-lg shadow-xl z-[60] max-h-48 overflow-y-auto py-1 animate-in fade-in zoom-in-95">
                  {suggestions.length > 0 && (
                    <div className="mb-2">
                      <div className="px-2 py-1 text-[9px] font-bold text-[#47444A] uppercase border-b border-[#E5E7EB] mb-1">{t('suggestedDiversion')}</div>
                      {suggestions.map(tag => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => handleAdd(tag)}
                          className="w-full text-left px-3 py-2 text-[11px] font-bold text-[#17171B] hover:bg-white hover:text-[#17171B] transition-colors"
                        >
                          🛤️ {tag}
                        </button>
                      ))}
                    </div>
                  )}
                  {showHistory && history.length > 0 && (
                    <div>
                      <div className="px-2 py-1 text-[9px] font-bold text-[#6B7280] uppercase border-b border-[#E5E7EB] mb-1">{t('recentSearch')}</div>
                      {history.map(term => (
                        <button
                          key={term}
                          type="button"
                          onClick={() => handleAdd(term)}
                          className="w-full text-left px-3 py-1.5 text-[11px] text-[#4B5563] hover:bg-white hover:text-[#17171B] flex items-center gap-2"
                        >
                          <svg className="w-3.5 h-3.5 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                          {term}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </form>
          </div>
        )}

        {diversionTabs.map((tab) => (
          <div key={tab} className="group relative">
            <button
              onClick={() => { setView(tab); onClose(); }} // Close sidebar on navigation
              className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-all ${
                currentView === tab 
                  ? 'bg-[#E5E7EB]/78 text-[#17171B] shadow-sm border border-[#D1D5DB]/85' 
                  : 'text-[#17171B] hover:bg-white/45'
              }`}
            >
              <span className="text-lg">🛤️</span>
              <span className="truncate pr-4 font-bold">{tab}</span>
            </button>
            <button 
              onClick={(e) => { e.stopPropagation(); onRemoveDiversionTab(tab); }}
              className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 p-1 text-[#6B7280] hover:text-[#17171B] transition-all"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        ))}
      </nav>

    </div>
  );
};

export default Sidebar;








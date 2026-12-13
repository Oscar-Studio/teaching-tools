import { useState } from 'react';
import { TopBar } from './components/TopBar';
import { NotebookLanding } from './components/Notebook/NotebookLanding';
import { useToolsConfig } from './hooks/useToolsConfig';

export default function App() {
  const { tools, loading, error } = useToolsConfig();
  const [query, setQuery] = useState('');
  const keyword = query.trim().toLocaleLowerCase();
  const results = tools.filter(tool => [tool.name, tool.description, ...(tool.tags || [])].join(' ').toLocaleLowerCase().includes(keyword));
  const noMatches = !loading && !error && keyword !== '' && !results.length;
  return <>
    <TopBar section="教学工具" query={query} onSearch={setQuery} />
    {!noMatches && <NotebookLanding tools={results} />}
    {(loading || error) && <p className="landing-status" role="status">{loading ? '正在加载…' : '加载失败，请刷新重试。'}</p>}
    {noMatches && (
      <div className="landing-status landing-empty" role="status">
        <img className="studio-peek" src="/peek.svg" alt="" width="84" height="91" />
        <p>暂时没有匹配的内容，试试其他关键词。</p>
        <button type="button" onClick={() => setQuery('')}>清空搜索</button>
      </div>
    )}
  </>;
}

import { createRoot } from 'react-dom/client';
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/screens.css';
import './styles/sync.css';
import { App } from './app/App';
import { applyTheme, prefs } from './app/prefs';

applyTheme(prefs.theme());
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(prefs.theme()));

// StrictMode는 개발 중 효과를 두 번 실행해 시드·캡처가 중복될 수 있어 쓰지 않는다(저장 경로는 멱등 가드도 있음).
createRoot(document.getElementById('root')!).render(<App />);

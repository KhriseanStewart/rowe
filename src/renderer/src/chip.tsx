import { createRoot } from 'react-dom/client'
import './assets/main.css'
import RoweMark from './components/RoweMark'

function Chip(): React.JSX.Element {
  return (
    <div className="flex h-full items-center justify-start p-1">
      <button
        type="button"
        aria-label="Ask Rowe about the highlighted text"
        className="panel-fill flex h-8 items-center gap-1.5 rounded-full border border-agent-stroke pr-3 pl-1 text-[12.5px] font-semibold tracking-tight text-agent-text transition-[transform,background-color] duration-100 hover:bg-agent-fill focus-visible:outline-2 focus-visible:outline-agent-accent active:scale-[0.97]"
        onClick={() => {
          void window.api.askHighlight()
        }}
      >
        <RoweMark className="size-6" />
        Ask Rowe
      </button>
    </div>
  )
}

document.documentElement.dataset.platform = window.api.platform

createRoot(document.getElementById('root')!).render(<Chip />)

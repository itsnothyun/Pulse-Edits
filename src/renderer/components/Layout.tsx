import type { ReactNode } from 'react'
import { Sidebar, type Page } from './Sidebar'

interface LayoutProps {
  children: ReactNode
  currentPage: Page
  onNavigate: (page: Page) => void
}

/**
 * Pulse Explorer's seamless shell: title bar and sidebar are bare areas of one
 * window sheet, and the page is the only card on it. No separators between
 * them. The sheet is a drag handle; everything interactive opts out.
 */
export function Layout({ children, currentPage, onNavigate }: LayoutProps): React.JSX.Element {
  return (
    <div className="app-backdrop drag relative flex h-screen w-screen overflow-hidden">
      <Sidebar currentPage={currentPage} onNavigate={onNavigate} />
      <main className="min-w-0 flex-1 pb-2 pr-2 pt-10">
        <div className="content-card no-drag h-full overflow-hidden">
          <div id="page-scroll" className="h-full overflow-y-auto pt-5">
            {children}
          </div>
        </div>
      </main>
    </div>
  )
}

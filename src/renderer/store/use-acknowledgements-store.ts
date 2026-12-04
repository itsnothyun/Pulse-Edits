import { create } from 'zustand'

interface AcknowledgementsStore {
  open: boolean
  setOpen: (open: boolean) => void
}

/** One Acknowledgements dialog per window: Settings → About and the app menu both open it. */
export const useAcknowledgementsStore = create<AcknowledgementsStore>((set) => ({
  open: false,
  setOpen: (open) => set({ open })
}))

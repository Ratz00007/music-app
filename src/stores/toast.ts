import { create } from "zustand";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastState {
  message: string;
  action?: ToastAction;
  showToast: (msg: string, action?: ToastAction) => void;
  clearToast: () => void;
}

let timer: number | null = null;

export const useToast = create<ToastState>((set) => ({
  message: "",
  action: undefined,
  showToast: (msg: string, action?: ToastAction) => {
    set({ message: msg, action });
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      set({ message: "", action: undefined });
      timer = null;
    }, 4000);
  },
  clearToast: () => {
    if (timer) window.clearTimeout(timer);
    timer = null;
    set({ message: "", action: undefined });
  },
}));

import { Toast } from '@/components/ui/Toast'
import { useToast } from '@/lib/toast-context'
import { oldSession, useOpenAddress } from '@/v2/oldAddresses'

export function ToastContainer() {
    const open = useOpenAddress()
    const { toasts, removeToast } = useToast()

    if (toasts.length === 0) {
        return null
    }

    return (
        <div
            className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+1rem)] z-50 flex flex-col items-center gap-2 px-3"
            aria-live="polite"
        >
            {toasts.map((toast) => (
                <Toast
                    key={toast.id}
                    title={toast.title}
                    body={toast.body}
                    className="cursor-pointer"
                    onClick={() => {
                        removeToast(toast.id)
                        const address = toast.url || (toast.sessionId ? oldSession(toast.sessionId) : '')
                        if (address) void open(address)
                    }}
                    onClose={() => removeToast(toast.id)}
                />
            ))}
        </div>
    )
}

import Link from 'next/link'
import { ChevronsUpDown, LogIn, LogOut, Settings, User } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAccountStatus, type AccountStatus } from '@/hooks/useAccountStatus'
import { getTrpc } from '@/lib/trpc'

/** Shows only while the rail is open: hovered, focused, or holding this menu open. */
const RAIL_OPEN_ONLY =
  'opacity-0 transition-opacity duration-200 group-hover/side:opacity-100 group-has-[:focus-visible]/side:opacity-100 group-data-[menu-open]/side:opacity-100'

function initials(text: string): string {
  const words = text.split(/[\s@._-]+/).filter(Boolean)
  return (words.length > 1 ? words[0][0] + words[1][0] : text.slice(0, 2)).toUpperCase()
}

function UserAvatar({ status }: { status: AccountStatus | null }) {
  const who = status?.name ?? status?.email
  return (
    <Avatar>
      {status?.image && <AvatarImage src={status.image} alt="" />}
      <AvatarFallback className="text-[11px] font-medium">
        {who ? initials(who) : <User className="size-3" aria-hidden="true" />}
      </AvatarFallback>
    </Avatar>
  )
}

/** The account entry at the foot of the sidebar rail (shadcn's NavUser pattern). */
export function NavUser({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [status] = useAccountStatus()
  const signedIn = status?.state === 'signed_in'
  const title = signedIn ? (status.name ?? status.email ?? 'Account') : 'Not signed in'

  const run = (action: () => Promise<unknown>, failure: string) =>
    action().catch((err) => toast.error(failure, { description: err instanceof Error ? err.message : String(err) }))

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        aria-label="Account menu"
        className="flex h-10 w-full items-center gap-2.5 p-[2px] rounded-xl text-[13px] outline-none transition-colors hover:bg-fill/60 focus-visible:ring-1 focus-visible:ring-ring/60 data-[state=open]:bg-fill"
      >
        <UserAvatar status={status} />
        <span className={`min-w-0 flex-1 truncate text-left ${RAIL_OPEN_ONLY}`}>{title}</span>
        <ChevronsUpDown className={`size-4 shrink-0 text-muted-foreground ${RAIL_OPEN_ONLY}`} aria-hidden="true" />
      </DropdownMenuTrigger>

      <DropdownMenuContent side="top" align="center" sideOffset={10} className="w-50">
        {/* <DropdownMenuLabel className="flex items-center gap-2.5 font-normal">
          <UserAvatar status={status} />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[13px] font-medium">{title}</div>
            {signedIn && status.name && status.email && (
              <div className="truncate text-xs text-muted-foreground">{status.email}</div>
            )}
          </div>
        </DropdownMenuLabel> 
        <DropdownMenuSeparator />*/}
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings />
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {signedIn ? (
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => run(() => getTrpc().account.logout.mutate(), 'Could not sign out')}
          >
            <LogOut />
            Log out
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => run(() => getTrpc().account.login.mutate(), 'Sign-in failed')}>
            <LogIn />
            Sign in
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

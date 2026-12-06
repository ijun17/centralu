import badge from '../../../../packages/ui/src/components/Badge.gallery.js'
import button from '../../../../packages/ui/src/components/Button.gallery.js'
import emptyState from '../../../../packages/ui/src/components/EmptyState.gallery.js'
import listRow from '../../../../packages/ui/src/components/ListRow.gallery.js'
import menu from '../../../../packages/ui/src/components/Menu.gallery.js'
import pill from '../../../../packages/ui/src/components/Pill.gallery.js'
import popover from '../../../../packages/ui/src/components/Popover.gallery.js'
import segmented from '../../../../packages/ui/src/components/Segmented.gallery.js'
import surface from '../../../../packages/ui/src/components/Surface.gallery.js'
import textInput from '../../../../packages/ui/src/components/TextInput.gallery.js'
import waitingCard from '../../../../packages/ui/src/components/WaitingCard.gallery.js'
import inboxPanel from '../../../../packages/ui/src/features/inbox/InboxPanel.gallery.js'
import sessionPane from '../../../../packages/ui/src/features/session/SessionPane.gallery.js'
import type { Entry } from './entry.js'

/** Every entry, by name: the page, the catalog and the completeness test read this one list */
export const ENTRIES: readonly Entry[] = [badge, button, emptyState, listRow, menu, pill, popover, segmented, surface, textInput, waitingCard, inboxPanel, sessionPane]

/**
 * The components' exports with no entry yet (tooling/design-gallery.test.ts fails on one that is neither here nor in an
 * entry). The list only shrinks: an entry takes its name off, and the test holds a ceiling on its length
 */
export const NO_ENTRY_YET: readonly string[] = [
  'ChoiceList',
  'CommandLogView',
  'CommitGraph',
  'DragRegion',
  'Fold',
  'IconButton',
  'InlineConfirm',
  'LoadFailed',
  'LoadFailedFold',
  'MarkLine',
  'Modal',
  'OverlayScrollbar',
  'ProgressBar',
  'RelativeAge',
  'ResizeHandle',
  'ShellBanner',
  'SkeletonLines',
  'ChatSkeleton',
  'SpanButton',
  'Switch',
  'Unreached',
  'StateDot',
  'Kbd',
  'Tooltip',
  // icons.tsx
  'PlusIcon',
  'GearIcon',
  'WindowMinIcon',
  'WindowMaxIcon',
  'WindowCloseIcon',
  'StopIcon',
  'RingIcon',
  'BackgroundIcon',
  'MailIcon',
  'SearchIcon',
  'DotsIcon',
  'CrownIcon',
  'AppIcon',
  'FolderPlusIcon',
  'CentraluMarkIcon',
  'CloseIcon',
  'ChevronIcon',
  'StepIcon',
  'SendIcon',
  'PencilIcon',
  'PlayIcon',
  'RestartIcon',
  'BranchIcon',
  'ChangesIcon',
  'BellIcon',
  'MonitorIcon',
  'ContrastIcon',
  'ShieldIcon',
  'ArchiveIcon',
  'FromArrowIcon',
  'MarkIcon',
  'PlanStepIcon',
  'StarIcon',
]

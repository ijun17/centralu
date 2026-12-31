import badge from '../../../../packages/ui/src/components/Badge.gallery.js'
import boundedText from '../../../../packages/ui/src/components/BoundedText.gallery.js'
import button from '../../../../packages/ui/src/components/Button.gallery.js'
import checkRow from '../../../../packages/ui/src/components/CheckRow.gallery.js'
import chipPresence from '../../../../packages/ui/src/components/ChipPresence.gallery.js'
import dialog from '../../../../packages/ui/src/components/Dialog.gallery.js'
import disclosure from '../../../../packages/ui/src/components/Disclosure.gallery.js'
import emptyState from '../../../../packages/ui/src/components/EmptyState.gallery.js'
import listRow from '../../../../packages/ui/src/components/ListRow.gallery.js'
import menu from '../../../../packages/ui/src/components/Menu.gallery.js'
import miniappIcon from '../../../../packages/ui/src/components/MiniappIcon.gallery.js'
import nameAndNote from '../../../../packages/ui/src/components/NameAndNote.gallery.js'
import optionRow from '../../../../packages/ui/src/components/OptionRow.gallery.js'
import pill from '../../../../packages/ui/src/components/Pill.gallery.js'
import popover from '../../../../packages/ui/src/components/Popover.gallery.js'
import segmented from '../../../../packages/ui/src/components/Segmented.gallery.js'
import surface from '../../../../packages/ui/src/components/Surface.gallery.js'
import textInput from '../../../../packages/ui/src/components/TextInput.gallery.js'
import waitingCard from '../../../../packages/ui/src/components/WaitingCard.gallery.js'
import webLink from '../../../../packages/ui/src/components/WebLink.gallery.js'
import icons from '../../../../packages/ui/src/components/icons.gallery.js'
import inboxPanel from '../../../../packages/ui/src/features/inbox/InboxPanel.gallery.js'
import sessionPane from '../../../../packages/ui/src/features/session/SessionPane.gallery.js'
import type { Entry } from './entry.js'

export const ENTRIES: readonly Entry[] = [badge, boundedText, button, checkRow, chipPresence, dialog, disclosure, emptyState, icons, listRow, menu, miniappIcon, nameAndNote, optionRow, pill, popover, segmented, surface, textInput, waitingCard, webLink, inboxPanel, sessionPane]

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
  'ArchiveIcon',
  'FromArrowIcon',
  'MarkIcon',
  'PlanStepIcon',
  'StarIcon',
]

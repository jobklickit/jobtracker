import SlidersHorizontal from "@lucide/svelte/icons/sliders-horizontal";
import Ellipsis from "@lucide/svelte/icons/ellipsis";
import Archive from "@lucide/svelte/icons/archive";
import Undo2 from "@lucide/svelte/icons/undo-2";
import Circle from "@lucide/svelte/icons/circle";
import Pencil from "@lucide/svelte/icons/pencil";
import Check from "@lucide/svelte/icons/check";
import X from "@lucide/svelte/icons/x";
import Tag from "@lucide/svelte/icons/tag";
import Plus from "@lucide/svelte/icons/plus";
import Info from "@lucide/svelte/icons/info";
import ChevronDown from "@lucide/svelte/icons/chevron-down";
import PanelLeftClose from "@lucide/svelte/icons/panel-left-close";
import UserRound from "@lucide/svelte/icons/user-round";
import Cog from "@lucide/svelte/icons/cog";
import Puzzle from "@lucide/svelte/icons/puzzle";
import MessageSquareHeart from "@lucide/svelte/icons/message-square-heart";
import Shield from "@lucide/svelte/icons/shield";
import LogOut from "@lucide/svelte/icons/log-out";
import LogIn from "@lucide/svelte/icons/log-in";
import UserPlus from "@lucide/svelte/icons/user-plus";
import MailPlus from "@lucide/svelte/icons/mail-plus";
import MapPin from "@lucide/svelte/icons/map-pin";
import Pin from "@lucide/svelte/icons/pin";
import House from "@lucide/svelte/icons/house";
import Blend from "@lucide/svelte/icons/blend";
import Building2 from "@lucide/svelte/icons/building-2";
import BriefcaseBusiness from "@lucide/svelte/icons/briefcase-business";
import Banknote from "@lucide/svelte/icons/banknote";
import CalendarClock from "@lucide/svelte/icons/calendar-clock";
import CircleAlert from "@lucide/svelte/icons/circle-alert";
import Car from "@lucide/svelte/icons/car";
import TrainFront from "@lucide/svelte/icons/train-front";
import Bike from "@lucide/svelte/icons/bike";
import Footprints from "@lucide/svelte/icons/footprints";
import Sparkles from "@lucide/svelte/icons/sparkles";
import Mail from "@lucide/svelte/icons/mail";
import Bell from "@lucide/svelte/icons/bell";
import KeyRound from "@lucide/svelte/icons/key-round";
import Trash2 from "@lucide/svelte/icons/trash-2";
import Save from "@lucide/svelte/icons/save";
import PlugZap from "@lucide/svelte/icons/plug-zap";
import BookOpen from "@lucide/svelte/icons/book-open";
import Copy from "@lucide/svelte/icons/copy";
import Send from "@lucide/svelte/icons/send";
import Plug from "@lucide/svelte/icons/plug";
import ChevronLeft from "@lucide/svelte/icons/chevron-left";
import ChevronRight from "@lucide/svelte/icons/chevron-right";
import ExternalLink from "@lucide/svelte/icons/external-link";
import FileText from "@lucide/svelte/icons/file-text";
import Upload from "@lucide/svelte/icons/upload";
import RefreshCw from "@lucide/svelte/icons/refresh-cw";
import Search from "@lucide/svelte/icons/search";
import Heart from "@lucide/svelte/icons/heart";
import Link from "@lucide/svelte/icons/link";
import Clock from "@lucide/svelte/icons/clock";
import CalendarPlus from "@lucide/svelte/icons/calendar-plus";
import ArrowUpRight from "@lucide/svelte/icons/arrow-up-right";
import Eye from "@lucide/svelte/icons/eye";
import EyeOff from "@lucide/svelte/icons/eye-off";
import CircleCheck from "@lucide/svelte/icons/circle-check";
import ArrowRight from "@lucide/svelte/icons/arrow-right";
import Sun from "@lucide/svelte/icons/sun";
import Moon from "@lucide/svelte/icons/moon";
import ContactRound from "@lucide/svelte/icons/contact-round";

/* Lucide icons by name. The map is the list of icons the app uses; add one here before using it. */
export const icons = {
  "sliders-horizontal": SlidersHorizontal,
  more: Ellipsis,
  ellipsis: Ellipsis,
  archive: Archive,
  "undo-2": Undo2,
  circle: Circle,
  pencil: Pencil,
  check: Check,
  x: X,
  tag: Tag,
  plus: Plus,
  info: Info,
  "chevron-down": ChevronDown,
  "panel-left-close": PanelLeftClose,
  "user-round": UserRound,
  cog: Cog,
  puzzle: Puzzle,
  "message-square-heart": MessageSquareHeart,
  shield: Shield,
  "log-out": LogOut,
  "log-in": LogIn,
  "user-plus": UserPlus,
  "mail-plus": MailPlus,
  "map-pin": MapPin,
  pin: Pin,
  house: House,
  blend: Blend,
  "building-2": Building2,
  "briefcase-business": BriefcaseBusiness,
  banknote: Banknote,
  "calendar-clock": CalendarClock,
  "circle-alert": CircleAlert,
  car: Car,
  "train-front": TrainFront,
  bike: Bike,
  footprints: Footprints,
  sparkles: Sparkles,
  mail: Mail,
  bell: Bell,
  "key-round": KeyRound,
  "trash-2": Trash2,
  save: Save,
  "plug-zap": PlugZap,
  "book-open": BookOpen,
  copy: Copy,
  send: Send,
  plug: Plug,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "external-link": ExternalLink,
  "file-text": FileText,
  upload: Upload,
  "refresh-cw": RefreshCw,
  search: Search,
  heart: Heart,
  link: Link,
  clock: Clock,
  "calendar-plus": CalendarPlus,
  "arrow-up-right": ArrowUpRight,
  eye: Eye,
  "eye-off": EyeOff,
  "circle-check": CircleCheck,
  "arrow-right": ArrowRight,
  sun: Sun,
  moon: Moon,
  "contact-round": ContactRound,
};

export type IconName = keyof typeof icons;

import { icons } from 'lucide'
import { writeFileSync,copyFileSync } from 'node:fs'
const requested=`PanelLeft SquarePen History StickyNote Monitor Smartphone Tablet Laptop Plus ArrowUp ChevronDown ChevronLeft ChevronRight ArrowUpRight ArrowRight Search Timer Clock3 AppWindow LayoutPanelLeft PanelsTopLeft Volume2 MapPin Clipboard Copy Trash2 Check CheckCheck X Ellipsis QrCode Link2 RefreshCw CircleCheck CircleX CircleAlert Inbox Bell SlidersHorizontal Settings2 Settings Command ListFilter Calendar Zap Sun Moon CircleHelp ShieldCheck Menu MessageCircle CircleDashed Wifi WifiOff Globe MousePointer2 Music Pencil LineChart Hourglass Play Sparkles CheckCircle2 Lightbulb Send ListChecks BadgeCheck Bookmark NotebookPen BookOpen CirclePlus Keyboard LockKeyhole ScanLine MessageSquareText Maximize2 Layers3 Grid2x2 Mic AudioLines CalendarClock UsersRound Image Film Paperclip File Download Upload AlignLeft MousePointerClick Pause Archive ArchiveRestore`.split(' ')
const exports={}
for(const key of requested){
  if(!icons[key]) {console.warn('Icon skipped',key); continue}
  exports[key]=icons[key].map(([tag,attrs])=>'<'+tag+' '+Object.entries(attrs).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>').join('')
}
writeFileSync('web/icons.js','// Generated from Lucide. See lucide-LICENSE.txt\nexport default '+JSON.stringify(exports)+'\n')
copyFileSync('node_modules/lucide/LICENSE','web/lucide-LICENSE.txt')
copyFileSync('node_modules/@fontsource-variable/inter/LICENSE','web/inter-LICENSE.txt')
copyFileSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2','web/inter.woff2')

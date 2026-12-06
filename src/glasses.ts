import {
  CreateStartUpPageContainer,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk'

/*
 * The canvas is 576x288. Container ids and names live here so upgrades cannot
 * silently no-op against a stale copy.
 */
const TEXT_CONTAINER_ID = 1
const TEXT_CONTAINER_NAME = 'main'
const LIST_CONTAINER_ID = 2
const LIST_CONTAINER_NAME = 'questions'

/*
 * Menu item ids are part of the protocol between the page and the handler in
 * main.ts. They are exported so the two cannot drift apart, and they start at
 * one because zero is reserved by the contextual menu protocol.
 */
export const MENU_SKIP_ITEM_ID = 1
export const MENU_DONE_ITEM_ID = 2

/*
 * The menu is declared with the page and the OS holds it. Every rebuild must
 * carry it again, otherwise the host clears the custom menu.
 */
const menu = new MenuContainerProperty({
  menuItems: [
    new MenuItemProperty({ itemName: 'Skip', itemID: MENU_SKIP_ITEM_ID }),
    new MenuItemProperty({ itemName: 'Done', itemID: MENU_DONE_ITEM_ID }),
  ],
})

export type GlassesHandlers = {
  onMenuItemSelected?: (itemID: number) => void
  onClick?: () => void
  onListSelect?: (index: number | undefined, name: string | undefined) => void
  onDoubleClick?: () => void
  onForegroundEnter?: () => void
  onForegroundExit?: () => void
  onLongPressStart?: () => void
  onLongPressRelease?: () => void
  onAudio?: (pcm: Uint8Array) => void
}

/*
 * Host builds disagree about which envelope carries a gesture: the SDK docs
 * route text-container gestures through `textEvent`, list containers through
 * `listEvent`, and newer templates also see taps and double taps on `sysEvent`.
 * The ticket guarantees long presses arrive on `sysEvent`, which is why that
 * envelope is preferred when several are present.
 */
function eventType(event: EvenHubEvent): OsEventTypeList | undefined {
  const type =
    event.sysEvent?.eventType ??
    event.listEvent?.eventType ??
    event.textEvent?.eventType
  if (type !== undefined) return type

  /*
   * CLICK_EVENT is zero, so protobuf omits it. A typeless list row is a click
   * on the current row; a missing index is row zero. A typeless textEvent is
   * also a click, and a typeless sysEvent needs a touch source.
   */
  if (event.listEvent !== undefined) return OsEventTypeList.CLICK_EVENT
  if (
    event.textEvent !== undefined &&
    event.textEvent.eventType === undefined
  ) {
    return OsEventTypeList.CLICK_EVENT
  }
  if (event.sysEvent?.eventSource !== undefined) {
    return OsEventTypeList.CLICK_EVENT
  }
  return undefined
}

function dispatch(event: EvenHubEvent, handlers: GlassesHandlers): void {
  /*
   * Menu clicks arrive as their own payload. Checking them first keeps an
   * accompanying touch envelope from being mistaken for a plain press.
   */
  const itemID = event.menuItemClickEvent?.itemID
  if (itemID !== undefined) {
    handlers.onMenuItemSelected?.(itemID)
    return
  }

  /*
   * Audio frames have no event type of their own and must reach the
   * transcription session while the microphone is open.
   */
  if (event.audioEvent !== undefined) {
    handlers.onAudio?.(event.audioEvent.audioPcm)
    return
  }

  switch (eventType(event)) {
    case OsEventTypeList.CLICK_EVENT:
      if (event.listEvent !== undefined) {
        handlers.onListSelect?.(
          event.listEvent.currentSelectItemIndex,
          event.listEvent.currentSelectItemName,
        )
      } else {
        handlers.onClick?.()
      }
      return
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      handlers.onDoubleClick?.()
      return
    case OsEventTypeList.LONG_PRESS_EVENT:
      handlers.onLongPressStart?.()
      return
    case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
      handlers.onLongPressRelease?.()
      return
    case OsEventTypeList.FOREGROUND_ENTER_EVENT:
      handlers.onForegroundEnter?.()
      return
    case OsEventTypeList.FOREGROUND_EXIT_EVENT:
      handlers.onForegroundExit?.()
      return
  }
}

function pageText(content: string, height: number, capture: number): TextContainerProperty {
  return new TextContainerProperty({
    xPosition: 0,
    yPosition: 0,
    width: 576,
    height,
    borderWidth: 0,
    borderColor: 5,
    paddingLength: 4,
    containerID: TEXT_CONTAINER_ID,
    containerName: TEXT_CONTAINER_NAME,
    content,
    isEventCapture: capture,
  })
}

function questionList(rows: string[]): ListContainerProperty {
  return new ListContainerProperty({
    xPosition: 0,
    yPosition: 96,
    width: 576,
    height: 192,
    borderWidth: 0,
    borderColor: 5,
    paddingLength: 4,
    containerID: LIST_CONTAINER_ID,
    containerName: LIST_CONTAINER_NAME,
    isEventCapture: 1,
    itemContainer: new ListItemContainerProperty({
      itemCount: rows.length,
      isItemSelectBorderEn: 1,
      itemName: rows,
    }),
  })
}

export async function startGlassesPage(
  bridge: EvenAppBridge,
  text: string,
  handlers: GlassesHandlers,
): Promise<void> {
  const result = await bridge.createStartUpPageContainer(
    new CreateStartUpPageContainer({
      containerTotalNum: 1,
      textObject: [pageText(text, 288, 1)],
      menuObject: menu,
    }),
  )

  if (result !== StartUpPageCreateResult.success) {
    console.error('createStartUpPageContainer failed:', result)
  } else {
    console.log('Glasses page ready')
  }

  bridge.onEvenHubEvent((event) => dispatch(event, handlers))
}

async function rebuild(
  bridge: EvenAppBridge,
  page: RebuildPageContainer,
): Promise<boolean> {
  page.menuObject = menu
  const rebuilt = await bridge.rebuildPageContainer(page)
  if (!rebuilt) console.error('rebuildPageContainer failed')
  return rebuilt
}

export function rebuildTextPage(
  bridge: EvenAppBridge,
  text: string,
): Promise<boolean> {
  return rebuild(
    bridge,
    new RebuildPageContainer({
      containerTotalNum: 1,
      textObject: [pageText(text, 288, 1)],
    }),
  )
}

export function rebuildQuestionPage(
  bridge: EvenAppBridge,
  question: string,
  rows: string[],
): Promise<boolean> {
  return rebuild(
    bridge,
    new RebuildPageContainer({
      containerTotalNum: 2,
      textObject: [pageText(question, 96, 0)],
      listObject: [questionList(rows)],
    }),
  )
}

export async function showGlassesText(
  bridge: EvenAppBridge,
  text: string,
): Promise<boolean> {
  const updated = await bridge.textContainerUpgrade(
    new TextContainerUpgrade({
      containerID: TEXT_CONTAINER_ID,
      containerName: TEXT_CONTAINER_NAME,
      content: text,
    }),
  )
  if (!updated) console.error('textContainerUpgrade failed')
  return updated
}

let offset = 0

export const now = () => Date.now() + offset

export const systemNow = () => Date.now()

export const advanceClock = (ms) => {
  offset += ms
}

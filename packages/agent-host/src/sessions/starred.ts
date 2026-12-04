/** The person's star keeps a session out of the archive until it is taken off (design §6 "별"): what every archive that meets one throws */
export class Starred extends Error {
  constructor() {
    super('This session is starred. Unstar it to archive it.')
  }
}

/** The quark that called one of this quark's services, as Matter stamped it
 * from the call's route, never from its input. */
export interface ServiceCaller {
  quark: string;
  title: string;
}

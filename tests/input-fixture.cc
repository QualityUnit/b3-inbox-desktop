// No OS API calls. Synthetic dispatch checks both the decoded action and its argument.
#include "../native/input/bridge.h"
bool b3::deliver(Event eventData, double x, double y) {
  return uint32_t(b3_input_pixel(x, 8)) == eventData.action &&
         uint32_t(b3_input_pixel(y, 65536)) == eventData.key;
}

/* E12 driver: the E4 runner passes no arguments, so run ngspice in batch mode on stdin without spinit. */
int ngspice_main(int argc, char **argv);
int main(void) {
    static char *argv[] = { "ngspice", "-b", "-n", 0 };
    return ngspice_main(3, argv);
}

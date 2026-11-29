// Top level of the filter block: the FIR filter with 12-bit samples.
module fir_top (
    input  wire        clk,
    input  wire        rst_n,
    input  wire [11:0] x,
    output wire [23:0] y
);
    fir #(.W(12)) u_fir (.clk(clk), .rst_n(rst_n), .x(x), .y(y));
endmodule

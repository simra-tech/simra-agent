// 4-tap FIR filter with 8-bit samples: a public test design. Revision 1.
module fir (
    input  wire        clk,
    input  wire        rst_n,
    input  wire [7:0]  x,
    output reg  [15:0] y
);
    reg [7:0] d0, d1, d2, d3;
    wire [15:0] acc = d0 * 8'd7 + d1 * 8'd25 + d2 * 8'd25 + d3 * 8'd7;
    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            d0 <= 0; d1 <= 0; d2 <= 0; d3 <= 0; y <= 0;
        end else begin
            d0 <= x; d1 <= d0; d2 <= d1; d3 <= d2; y <= acc;
        end
    end
endmodule
